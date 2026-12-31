import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { config, defaultExecRepoPath } from '../config.js';
import type { ExecutionResult, Project } from './store.js';

const execFileAsync = promisify(execFile);

/** Map project artifact toggles to runner env vars (Playwright QA_* / Cypress QA_*). */
function applyArtifactEnv(env: NodeJS.ProcessEnv, project: Project): void {
  const eo = project.executionOptions;
  env.QA_TRACE = eo?.trace === false ? 'off' : 'retain-on-failure';
  env.QA_VIDEO = eo?.video === false ? 'off' : 'retain-on-failure';
  env.QA_SCREENSHOT = eo?.screenshot === false ? 'off' : 'only-on-failure';
}

interface PwJsonReport {
  stats?: { expected?: number; unexpected?: number; flaky?: number; skipped?: number; duration?: number };
  suites?: PwSuite[];
}

/** Copy Playwright artifacts (traces, videos, screenshots) into backend data for serving. */
async function collectArtifacts(projectId: string): Promise<ExecutionResult['artifacts']> {
  const src = path.join(config.execRepoPath, 'test-results');
  const dest = path.resolve(process.cwd(), 'data', 'artifacts', projectId);
  await fs.rm(dest, { recursive: true, force: true });
  const exists = await fs.stat(src).then(() => true).catch(() => false);
  if (!exists) return [];
  await fs.cp(src, dest, { recursive: true });

  const out: NonNullable<ExecutionResult['artifacts']> = [];
  const walk = async (dir: string): Promise<void> => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { await walk(p); continue; }
      const ext = path.extname(e.name).toLowerCase();
      const kind = ext === '.zip' ? 'trace' as const
        : ['.webm', '.mp4'].includes(ext) ? 'video' as const
        : ['.png', '.jpg', '.jpeg'].includes(ext) ? 'screenshot' as const
        : null;
      if (kind) {
        out.push({
          name: path.relative(dest, p).replace(/\\/g, '/'),
          kind,
          label: path.basename(path.dirname(p))
        });
      }
    }
  };
  await walk(dest);
  return out;
}
interface PwSuite {
  title?: string;
  file?: string;
  specs?: Array<{ title?: string; ok?: boolean; file?: string; tests?: Array<{ status?: string; results?: Array<{ error?: { message?: string }; duration?: number }> }> }>;
  suites?: PwSuite[];
}

function collectFailures(suites: PwSuite[] = [], out: ExecutionResult['failures'] = []): ExecutionResult['failures'] {
  for (const suite of suites) {
    for (const spec of suite.specs ?? []) {
      if (spec.ok === false) {
        const error = spec.tests?.flatMap((t) => t.results ?? []).find((r) => r.error)?.error?.message;
        out?.push({ title: spec.title ?? suite.title ?? 'unknown', file: spec.file ?? suite.file, error: error?.slice(0, 500) });
      }
    }
    collectFailures(suite.suites, out);
  }
  return out;
}

function collectTests(suites: PwSuite[] = [], out: NonNullable<ExecutionResult['tests']> = []): NonNullable<ExecutionResult['tests']> {
  for (const suite of suites) {
    for (const spec of suite.specs ?? []) {
      const statuses = (spec.tests ?? []).map((t) => t.status ?? '');
      const status =
        statuses.includes('flaky') ? 'flaky' as const
        : statuses.length > 0 && statuses.every((s) => s === 'skipped') ? 'skipped' as const
        : spec.ok === false ? 'failed' as const
        : spec.ok === true ? 'passed' as const
        : 'skipped' as const;
      const results = (spec.tests ?? []).flatMap((t) => t.results ?? []);
      const durationMs = results.reduce((a, r) => a + (r.duration ?? 0), 0) || undefined;
      const error = results.find((r) => r.error)?.error?.message?.slice(0, 500);
      out.push({
        title: spec.title ?? suite.title ?? 'unknown',
        file: spec.file ?? suite.file,
        status,
        durationMs,
        error
      });
    }
    collectTests(suite.suites, out);
  }
  return out;
}

/**
 * Executes generated Playwright specs inside the bundled executor/
 * workspace (or EXECUTION_REPO_PATH when an external framework repo is set).
 * Spec files are staged under tests/generated/<projectId>/ and run with the
 * chromium project; BASE_URL is overridden with the project's targetUrl when set.
 * The bundled executor auto-installs its npm deps and chromium on first use.
 *
 * Only Playwright is executable locally — other frameworks are expected to run
 * in their own CI pipeline (the generated CI files cover that).
 */
export async function executeProject(project: Project): Promise<ExecutionResult> {
  const framework = project.framework ?? 'Playwright';
  if (!project.scripts?.length) {
    return { supported: false, framework, reason: 'No scripts generated yet' };
  }
  if (framework === 'Cypress') return executeCypress(project);
  if (framework === 'pytest') return executePytest(project);
  if (framework !== 'Playwright') {
    return { supported: false, framework, reason: `${framework} execution requires its own toolchain (JDK/Maven/Appium) — use the generated CI pipeline instead.` };
  }
  if (!(await fs.stat(config.execRepoPath).then(() => true).catch(() => false))) {
    return { supported: false, framework, reason: `Execution repo not found at ${config.execRepoPath}` };
  }

  const started = Date.now();
  const stageDir = path.join(config.execRepoPath, 'tests', 'generated', project.id);
  await fs.rm(stageDir, { recursive: true, force: true });
  await fs.mkdir(stageDir, { recursive: true });

  // Stage ALL generated files preserving their relative structure — specs,
  // page objects and fixtures must keep their import paths intact.
  let written = 0;
  let skipped = 0;
  for (const file of project.scripts) {
    const rel = file.path.replace(/^\.\//, '');
    if (rel.includes('..') || path.isAbsolute(rel)) { skipped++; continue; }
    const dest = path.join(stageDir, rel);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, file.content, 'utf8');
    written++;
  }
  const specCount = project.scripts.filter((f) => /\.(spec|test)\.[jt]sx?$/.test(f.path)).length;

  if (specCount === 0) {
    return { supported: false, framework, reason: 'No runnable *.spec.ts files in generated scripts', filesWritten: 0, filesSkipped: skipped };
  }

  // Invoke the Playwright CLI JS directly — avoids npx/.cmd spawn issues on Windows.
  // npm workspaces hoist deps to the repo-root node_modules — check both.
  const cliCandidates = [
    path.join(config.execRepoPath, 'node_modules', '@playwright', 'test', 'cli.js'),
    path.join(config.execRepoPath, 'node_modules', 'playwright', 'cli.js'),
    path.join(config.execRepoPath, '..', 'node_modules', '@playwright', 'test', 'cli.js'),
    path.join(config.execRepoPath, '..', 'node_modules', 'playwright', 'cli.js')
  ];
  let cliPath = cliCandidates.find((p) => fsSync.existsSync(p));
  if (!cliPath) {
    if (config.execRepoPath !== defaultExecRepoPath) {
      return { supported: false, framework, reason: 'Playwright CLI not found in execution repo (run npm install there)' };
    }
    // Bundled executor: install workspace deps from the repo root on first use
    // (npm hoists @playwright/test into the root node_modules).
    await execFileAsync('npm', ['install', '--no-audit', '--no-fund'], {
      cwd: path.dirname(config.execRepoPath),
      shell: process.platform === 'win32',
      timeout: 10 * 60_000
    });
    cliPath = cliCandidates.find((p) => fsSync.existsSync(p));
    if (!cliPath) {
      return { supported: false, framework, reason: 'Playwright install failed in bundled executor' };
    }
  }

  const relStage = path.relative(config.execRepoPath, stageDir).replace(/\\/g, '/');
  const env = { ...process.env };
  if (project.targetUrl) env.BASE_URL = project.targetUrl;
  applyArtifactEnv(env, project);

  // Clear previous artifacts so stale traces/videos don't leak into this run.
  await fs.rm(path.join(config.execRepoPath, 'test-results'), { recursive: true, force: true }).catch(() => {});

  const runOnce = () =>
    execFileAsync(
      process.execPath,
      [
        cliPath as string, 'test', relStage, '--project=chromium',
        '--reporter=json'
      ],
      { cwd: config.execRepoPath, env, timeout: config.execTimeoutMs, maxBuffer: 64 * 1024 * 1024 }
    );

  const parseReport = (stdout: string | undefined): ExecutionResult | null => {
    if (!stdout) return null;
    try {
      // stdout may contain logs before the JSON report — parse from the first '{'.
      const jsonStart = stdout.indexOf('{');
      const report = JSON.parse(stdout.slice(jsonStart)) as PwJsonReport;
      const stats = report.stats ?? {};
      return {
        supported: true,
        framework,
        stats: {
          expected: stats.expected ?? 0,
          unexpected: stats.unexpected ?? 0,
          flaky: stats.flaky ?? 0,
          skipped: stats.skipped ?? 0,
          durationMs: stats.duration ?? Date.now() - started
        },
        failures: collectFailures(report.suites),
        tests: collectTests(report.suites),
        filesWritten: written,
        filesSkipped: skipped,
        durationMs: Date.now() - started,
        ranAt: new Date().toISOString()
      };
    } catch {
      return null;
    }
  };

  const looksLikeMissingBrowser = (text: string) =>
    /Executable doesn't exist|browserType\.launch|Please run .*install/i.test(text);

  const finalize = async (result: ExecutionResult): Promise<ExecutionResult> => {
    result.artifacts = await collectArtifacts(project.id).catch(() => []);
    return result;
  };

  try {
    const { stdout } = await runOnce();
    const result = parseReport(stdout);
    if (result) return finalize(result);
    return {
      supported: true,
      framework,
      reason: 'Could not parse Playwright JSON report',
      filesWritten: written,
      filesSkipped: skipped,
      durationMs: Date.now() - started,
      ranAt: new Date().toISOString()
    };
  } catch (error) {
    const execErr = error as { stdout?: string; stderr?: string; message?: string };
    const parsed = parseReport(execErr.stdout);
    if (parsed) return finalize(parsed);

    // Playwright exits non-zero when tests fail (report already handled above).
    // If the browser binary is missing, install chromium once and retry.
    const errText = `${execErr.stdout ?? ''}\n${execErr.stderr ?? ''}\n${execErr.message ?? ''}`;
    if (looksLikeMissingBrowser(errText)) {
      try {
        await execFileAsync(process.execPath, [cliPath as string, 'install', 'chromium'], {
          cwd: config.execRepoPath,
          timeout: 15 * 60_000,
          maxBuffer: 16 * 1024 * 1024
        });
        const retry = await runOnce();
        const retried = parseReport(retry.stdout);
        if (retried) return finalize(retried);
      } catch (retryError) {
        const retryErr = retryError as { stdout?: string; message?: string };
        const retried = parseReport(retryErr.stdout);
        if (retried) return finalize(retried);
        return {
          supported: true,
          framework,
          reason: `Chromium install/run failed: ${retryErr.message?.slice(0, 300)}`,
          filesWritten: written,
          filesSkipped: skipped,
          durationMs: Date.now() - started,
          ranAt: new Date().toISOString()
        };
      }
    }

    return {
      supported: true,
      framework,
      reason: `Execution failed to complete: ${execErr.message?.slice(0, 300)}`,
      filesWritten: written,
      filesSkipped: skipped,
      durationMs: Date.now() - started,
      ranAt: new Date().toISOString()
    };
  }
}

/* ------------------------- Cypress runner ------------------------- */

const CY_RUNNER = path.resolve(process.cwd(), '../cypress-runner');

async function stageAll(project: Project, runnerDir: string, preserve?: string[]): Promise<{ written: number; skipped: number }> {
  if (preserve) {
    for (const rel of preserve) {
      const abs = path.join(runnerDir, rel);
      if (!abs.startsWith(runnerDir)) continue;
      await fs.rm(abs, { recursive: true, force: true });
    }
  } else {
    await fs.rm(runnerDir, { recursive: true, force: true });
  }
  let written = 0, skipped = 0;
  for (const file of project.scripts ?? []) {
    const rel = file.path.replace(/^\.\//, '');
    if (rel.includes('..') || path.isAbsolute(rel)) { skipped++; continue; }
    const dest = path.join(runnerDir, rel);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, file.content, 'utf8');
    written++;
  }
  return { written, skipped };
}

interface CyJson {
  stats?: { tests?: number; passes?: number; failures?: number; pending?: number; duration?: number };
  results?: Array<{ name?: string; tests?: Array<{ title?: string; tests?: Array<{ status?: string; displayError?: string }> }> }>;
}

function collectCyFailures(results: CyJson['results'] = []): ExecutionResult['failures'] {
  const out: NonNullable<ExecutionResult['failures']> = [];
  for (const spec of results ?? []) {
    for (const t of spec.tests ?? []) {
      for (const attempt of t.tests ?? []) {
        if (attempt.status === 'failed') {
          out.push({ title: t.title ?? spec.name ?? 'unknown', file: spec.name, error: attempt.displayError?.slice(0, 500) });
        }
      }
    }
  }
  return out;
}

function collectCyTests(results: CyJson['results'] = []): NonNullable<ExecutionResult['tests']> {
  const out: NonNullable<ExecutionResult['tests']> = [];
  for (const spec of results ?? []) {
    for (const t of spec.tests ?? []) {
      const attempts = t.tests ?? [];
      const status =
        attempts.some((a) => a.status === 'failed') ? 'failed' as const
        : attempts.every((a) => a.status === 'pending') ? 'skipped' as const
        : 'passed' as const;
      const error = attempts.find((a) => a.status === 'failed')?.displayError?.slice(0, 500);
      out.push({ title: t.title ?? spec.name ?? 'unknown', file: spec.name, status, error });
    }
  }
  return out;
}

async function ensureCypressInstalled(): Promise<string | null> {
  const candidates = [
    path.join(CY_RUNNER, 'node_modules', 'cypress', 'bin', 'cypress'),
    path.join(CY_RUNNER, 'node_modules', 'cypress', 'bin', 'cypress.cmd')
  ];
  const found = candidates.find((p) => fsSync.existsSync(p));
  if (found) return found;
  await execFileAsync('npm', ['install', '--no-audit', '--no-fund'], {
    cwd: CY_RUNNER, shell: process.platform === 'win32', timeout: 15 * 60_000
  });
  return candidates.find((p) => fsSync.existsSync(p)) ?? null;
}

async function executeCypress(project: Project): Promise<ExecutionResult> {
  const started = Date.now();
  const staged = project.scripts!.filter((f) => /\.(cy|spec)\.[jt]sx?$/.test(f.path) || /cypress\/e2e\//.test(f.path));
  const tempProject = { ...project, scripts: staged.length ? staged : project.scripts };
  // Wipe only generated-spec dirs — never node_modules, config or support files.
  const { written, skipped } = await stageAll(tempProject, CY_RUNNER, ['cypress/e2e', 'tests', 'cypress/integration']);
  if (!written) return { supported: false, framework: 'Cypress', reason: 'No runnable Cypress spec files generated', filesWritten: 0, filesSkipped: skipped };

  const cli = await ensureCypressInstalled().catch(() => null);
  if (!cli) return { supported: false, framework: 'Cypress', reason: 'Cypress install failed in cypress-runner' };

  const env = { ...process.env };
  if (project.targetUrl) env.BASE_URL = project.targetUrl;
  applyArtifactEnv(env, project);
  try {
    const { stdout } = await execFileAsync(
      process.execPath,
      [cli, 'run', '--browser', 'electron', '--reporter', 'json'],
      { cwd: CY_RUNNER, env, timeout: config.execTimeoutMs, maxBuffer: 64 * 1024 * 1024 }
    );
    const jsonStart = stdout.indexOf('{');
    const report = JSON.parse(stdout.slice(jsonStart)) as CyJson;
    const s = report.stats ?? {};
    return {
      supported: true, framework: 'Cypress',
      stats: { expected: s.passes ?? 0, unexpected: s.failures ?? 0, flaky: 0, skipped: s.pending ?? 0, durationMs: s.duration ?? Date.now() - started },
      failures: collectCyFailures(report.results),
      tests: collectCyTests(report.results),
      filesWritten: written, filesSkipped: skipped,
      durationMs: Date.now() - started, ranAt: new Date().toISOString()
    };
  } catch (error) {
    const e = error as { stdout?: string; message?: string };
    try {
      const jsonStart = (e.stdout ?? '').indexOf('{');
      const report = JSON.parse((e.stdout ?? '').slice(jsonStart)) as CyJson;
      const s = report.stats ?? {};
      return {
        supported: true, framework: 'Cypress',
        stats: { expected: s.passes ?? 0, unexpected: s.failures ?? 0, flaky: 0, skipped: s.pending ?? 0, durationMs: s.duration ?? Date.now() - started },
        failures: collectCyFailures(report.results),
        tests: collectCyTests(report.results),
        filesWritten: written, filesSkipped: skipped,
        durationMs: Date.now() - started, ranAt: new Date().toISOString()
      };
    } catch {
      return { supported: true, framework: 'Cypress', reason: `Cypress run failed: ${e.message?.slice(0, 300)}`, filesWritten: written, filesSkipped: skipped, durationMs: Date.now() - started, ranAt: new Date().toISOString() };
    }
  }
}

/* --------------------------- pytest runner --------------------------- */

const PY_RUNNER = path.resolve(process.cwd(), '../python-runner');

function findPython(): string | null {
  for (const cmd of ['python', 'python3', 'py']) {
    try {
      execFileSync(cmd, ['--version'], { stdio: 'pipe', shell: process.platform === 'win32' });
      return cmd;
    } catch { /* try next */ }
  }
  return null;
}

async function executePytest(project: Project): Promise<ExecutionResult> {
  const started = Date.now();
  const py = findPython();
  if (!py) {
    return { supported: false, framework: 'pytest', reason: 'Python not found on this machine � install Python 3 to run pytest specs locally, or use the generated CI pipeline.' };
  }
  const venvDir = path.join(PY_RUNNER, '.venv');
  const venvPython = path.join(venvDir, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const depsMarker = path.join(PY_RUNNER, '.deps-ok');

  if (!fsSync.existsSync(venvPython)) {
    await execFileAsync(py, ['-m', 'venv', venvDir], { timeout: 120_000 });
  }
  if (!fsSync.existsSync(depsMarker)) {
    await execFileAsync(venvPython, ['-m', 'pip', 'install', '-q', 'pytest', 'requests', 'httpx'], { timeout: 5 * 60_000 });
    await fs.writeFile(depsMarker, 'ok');
  }

  const { written, skipped } = await stageAll(project, path.join(PY_RUNNER, 'tests'));
  const pyFiles = project.scripts!.filter((f) => f.path.endsWith('.py'));
  if (!pyFiles.length) {
    return { supported: false, framework: 'pytest', reason: 'No .py spec files in generated scripts', filesWritten: written, filesSkipped: skipped };
  }

  const junitPath = path.join(PY_RUNNER, 'junit.xml');
  try {
    await execFileAsync(venvPython, ['-m', 'pytest', 'tests', '-q', `--junitxml=${junitPath}`], {
      cwd: PY_RUNNER, timeout: config.execTimeoutMs, maxBuffer: 16 * 1024 * 1024
    });
  } catch { /* pytest exits non-zero on failures � junit still written */ }

  let stats = { expected: 0, unexpected: 0, flaky: 0, skipped: 0 };
  const failures: NonNullable<ExecutionResult['failures']> = [];
  const tests: NonNullable<ExecutionResult['tests']> = [];
  try {
    const xml = await fs.readFile(junitPath, 'utf8');
    const suite = xml.match(/<testsuite[^>]*>/)?.[0] ?? '';
    const num = (k: string) => Number(suite.match(new RegExp(`${k}="(\\d+)"`))?.[1] ?? 0);
    stats = { expected: num('tests') - num('failures') - num('errors') - num('skipped'), unexpected: num('failures') + num('errors'), flaky: 0, skipped: num('skipped') };
    for (const m of xml.matchAll(/<testcase[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/testcase>|<testcase[^>]*name="([^"]+)"[^>]*\/>/g)) {
      const name = m[1] ?? m[3] ?? 'unknown';
      const inner = m[2] ?? '';
      const cls = m[0].match(/classname="([^"]+)"/)?.[1];
      const failed = /<(failure|error)[\s>]/.test(inner);
      const skipped = /<skipped[\s>]/.test(inner);
      const status = failed ? 'failed' as const : skipped ? 'skipped' as const : 'passed' as const;
      if (failed) failures.push({ title: name, file: cls, error: undefined });
      tests.push({ title: name, file: cls, status });
    }
  } catch { /* report missing */ }

  return {
    supported: true, framework: 'pytest', stats: { ...stats, durationMs: Date.now() - started },
    failures, tests, filesWritten: written, filesSkipped: skipped,
    durationMs: Date.now() - started, ranAt: new Date().toISOString()
  };
}
