import { createRequire } from 'node:module';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Project } from './store.js';
import { allureResults, mochawesomeReportData, type MochawesomeReport } from './reports.js';

const require = createRequire(import.meta.url);
const allureCommand = require('allure-commandline') as (args: string[]) => ChildProcess;
const mochawesomeGenerator = require('mochawesome-report-generator') as {
  create(data: MochawesomeReport, options: Record<string, unknown>): Promise<unknown>;
};

const allureReportCache = new Map<string, { runId: string; reportDir: string; generation: Promise<string> }>();

function runAllure(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = allureCommand(args);
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`Allure report generation exited with ${signal ?? `code ${code}`}`));
    });
  });
}

async function generateAllureReport(project: Project): Promise<string> {
  const runId = project.execution?.ranAt ?? `not-executed-${project.createdAt}`;
  const cached = allureReportCache.get(project.id);
  if (cached?.runId === runId) return cached.generation;

  const reportsRoot = path.resolve(process.cwd(), 'data', 'reports');
  const projectRoot = path.resolve(reportsRoot, project.id);
  if (!projectRoot.startsWith(reportsRoot + path.sep)) {
    throw new Error('Invalid project ID for Allure report output');
  }
  const reportDir = path.join(projectRoot, 'allure-report');
  const generation = (async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-platform-allure-'));
    const resultsDir = path.join(tempDir, 'allure-results');
    try {
      const output = allureResults(project);
      for (const file of output.files) {
        const destination = path.resolve(tempDir, file.name);
        if (!destination.startsWith(tempDir + path.sep)) {
          throw new Error('Invalid path in generated Allure results');
        }
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.writeFile(destination, file.content, 'utf8');
      }

      const artifactRoot = path.resolve(process.cwd(), 'data', 'artifacts', project.id);
      for (const attachment of output.attachments) {
        const source = path.resolve(artifactRoot, attachment.artifact);
        if (!source.startsWith(artifactRoot + path.sep)) continue;
        const destination = path.join(resultsDir, attachment.source);
        if (await fs.stat(source).then((stat) => stat.isFile()).catch(() => false)) {
          await fs.copyFile(source, destination);
        }
      }

      await fs.mkdir(projectRoot, { recursive: true });
      await fs.rm(reportDir, { recursive: true, force: true });
      await runAllure(['generate', resultsDir, '--clean', '--output', reportDir]);
      await fs.access(path.join(reportDir, 'index.html'));
      return reportDir;
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  })();
  const entry = { runId, reportDir, generation };
  allureReportCache.set(project.id, entry);
  try {
    return await generation;
  } catch (error) {
    if (allureReportCache.get(project.id) === entry) allureReportCache.delete(project.id);
    throw error;
  }
}

export async function allureReportFile(project: Project, fileName: string): Promise<string> {
  const reportDir = await generateAllureReport(project);
  const filePath = path.resolve(reportDir, fileName);
  if (!filePath.startsWith(reportDir + path.sep)) {
    throw new Error('Invalid Allure report file path');
  }
  return filePath;
}

export async function renderMochawesomeReport(project: Project): Promise<string> {
  const reportDir = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-platform-mochawesome-'));
  const reportPath = path.join(reportDir, 'mochawesome.html');
  try {
    await mochawesomeGenerator.create(mochawesomeReportData(project), {
      reportDir,
      reportFilename: 'mochawesome',
      reportTitle: `${project.appName ?? 'QA execution'} — Mochawesome`,
      reportPageTitle: 'Mochawesome Report',
      inlineAssets: true,
      timestamp: false,
      autoOpen: false,
      overwrite: true
    });
    return await fs.readFile(reportPath, 'utf8');
  } finally {
    await fs.rm(reportDir, { recursive: true, force: true });
  }
}
