import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { config, defaultExecRepoPath } from '../config.js';
import type { ExecutionResult, Project } from './store.js';

const execFileAsync = promisify(execFile);

interface PwJsonReport {
  stats?: { expected?: number; unexpected?: number; flaky?: number; skipped?: number; duration?: number };
  suites?: PwSuite[];
}
interface PwSuite {
  title?: string;
  file?: string;
  specs?: Array<{ title?: string; ok?: boolean; file?: string; tests?: Array<{ status?: string; results?: Array<{ error?: { message?: string } }> }> }>;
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
  if (framework !== 'Playwright') {
    return { supported: false, framework, reason: `${framework} execution requires its own toolchain — use the generated CI pipeline instead.` };
  }
  if (!project.scripts?.length) {
    return { supported: false, framework, reason: 'No scripts generated yet' };
  }
  if (!(await fs.stat(config.execRepoPath).then(() => true).catch(() => false))) {
    return { supported: false, framework, reason: `Execution repo not found at ${config.execRepoPath}` };
  }

  const started = Date.now();
  const stageDir = path.join(config.execRepoPath, 'tests', 'generated', project.id);
  await fs.rm(stageDir, { recursive: true, force: true });
  await fs.mkdir(stageDir, { recursive: true });

  // Stage only runnable spec files; helpers/page objects keep their relative
  // structure under the stage dir so imports resolve when possible.
  let written = 0;
  let skipped = 0;
  const usedNames = new Set<string>();
  for (const file of project.scripts) {
    const base = path.basename(file.path);
    if (!/\.(spec|test)\.[jt]sx?$/.test(base)) {
      skipped++;
      continue;
    }
    let name = base;
    while (usedNames.has(name)) name = `x-${name}`;
    usedNames.add(name);
    await fs.writeFile(path.join(stageDir, name), file.content, 'utf8');
    written++;
  }

  if (written === 0) {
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

  const runOnce = () =>
    execFileAsync(
      process.execPath,
      [cliPath as string, 'test', relStage, '--project=chromium', '--reporter=json'],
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

  try {
    const { stdout } = await runOnce();
    const result = parseReport(stdout);
    if (result) return result;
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
    if (parsed) return parsed;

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
        if (retried) return retried;
      } catch (retryError) {
        const retryErr = retryError as { stdout?: string; message?: string };
        const retried = parseReport(retryErr.stdout);
        if (retried) return retried;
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
