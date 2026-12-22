import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { config } from '../config.js';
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
 * Executes generated Playwright specs inside the framework repo
 * (EXECUTION_REPO_PATH, default: sibling sdet-playwright-enterprise checkout).
 * Spec files are staged under tests/generated/<projectId>/ and run with the
 * chromium project; BASE_URL is overridden with the project's targetUrl when set.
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

  const relStage = path.relative(config.execRepoPath, stageDir).replace(/\\/g, '/');
  const env = { ...process.env };
  if (project.targetUrl) env.BASE_URL = project.targetUrl;

  // Invoke the Playwright CLI JS directly — avoids npx/.cmd spawn issues on Windows.
  const cliCandidates = [
    path.join(config.execRepoPath, 'node_modules', '@playwright', 'test', 'cli.js'),
    path.join(config.execRepoPath, 'node_modules', 'playwright', 'cli.js')
  ];
  const cliPath = cliCandidates.find((p) => fsSync.existsSync(p));
  if (!cliPath) {
    return { supported: false, framework, reason: 'Playwright CLI not found in execution repo (run npm install there)' };
  }

  try {
    const { stdout } = await execFileAsync(
      process.execPath,
      [cliPath, 'test', relStage, '--project=chromium', '--reporter=json'],
      { cwd: config.execRepoPath, env, timeout: config.execTimeoutMs, maxBuffer: 64 * 1024 * 1024 }
    );
    // stdout may contain global-setup logs before the JSON report — parse from the first '{'.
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
  } catch (error) {
    // Playwright exits non-zero when tests fail — the JSON report is still on stdout.
    const execErr = error as { stdout?: string; message?: string };
    if (execErr.stdout) {
      try {
        const jsonStart = execErr.stdout.indexOf('{');
        const report = JSON.parse(execErr.stdout.slice(jsonStart)) as PwJsonReport;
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
      } catch { /* fall through */ }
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
