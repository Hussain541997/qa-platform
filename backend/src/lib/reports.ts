import { randomUUID } from 'node:crypto';
import type { ExecutionResult, Project } from './store.js';

interface Case {
  id?: string; title?: string; storyId?: string; priority?: string; type?: string;
  preconditions?: string[]; steps?: string[]; expectedResults?: string[];
}

function casesOf(project: Project): Case[] {
  return ((project.testCases as { testCases?: Case[] })?.testCases) ?? [];
}

type ReportTest = NonNullable<ExecutionResult['tests']>[number];

function testsForReport(project: Project): ReportTest[] {
  const execution = project.execution;
  if (execution?.tests?.length) return execution.tests;
  if (!execution?.stats) {
    return (execution?.failures ?? []).map((failure) => ({
      title: failure.title,
      file: failure.file,
      status: 'failed',
      error: failure.error
    }));
  }

  const failures = execution.failures ?? [];
  const tests: ReportTest[] = failures.map((failure) => ({
    title: failure.title,
    file: failure.file,
    status: 'failed',
    error: failure.error
  }));
  for (let i = failures.length; i < execution.stats.unexpected; i++) {
    tests.push({ title: `Failed test ${i + 1}`, status: 'failed' });
  }
  for (let i = 0; i < execution.stats.expected; i++) {
    tests.push({ title: `Passed test ${i + 1}`, status: 'passed' });
  }
  for (let i = 0; i < execution.stats.flaky; i++) {
    tests.push({ title: `Flaky test ${i + 1}`, status: 'flaky' });
  }
  for (let i = 0; i < execution.stats.skipped; i++) {
    tests.push({ title: `Skipped test ${i + 1}`, status: 'skipped' });
  }
  return tests;
}

function storiesOf(project: Project) {
  return Array.isArray(project.stories) ? (project.stories as Array<{ id?: string; title?: string; priority?: string }>) : [];
}
function escXml(s: unknown): string {
  return String(s ?? '')
    .replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]!));
}
function csvCell(s: unknown): string {
  const v = String(s ?? '');
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Extract a generated case ID (TC-001) embedded in a test title like "[TC-001] ...". */
export function caseIdOf(s?: string): string | undefined {
  const m = s?.match(/\bTC-?(\d{1,4})\b/i);
  return m ? `TC-${m[1].padStart(3, '0')}` : undefined;
}

/** Machine-readable JSON report: full pipeline + execution + traceability. */
export function reportJson(project: Project): string {
  const stories = storiesOf(project);
  const cases = casesOf(project);
  return JSON.stringify({
    project: {
      id: project.id,
      appName: project.appName,
      targetUrl: project.targetUrl,
      createdAt: project.createdAt,
      framework: project.framework,
      selection: project.selection,
      pullRequest: project.pullRequest
    },
    prd: project.prd ? { fileName: project.prd.fileName, charCount: project.prd.charCount } : undefined,
    stories: stories.length,
    testCases: cases.length,
    scenarios: (project.testCases as { scenarios?: unknown[] })?.scenarios?.length ?? 0,
    generatedFiles: [...(project.scripts ?? []), ...(project.ci ?? [])].map((f) => f.path),
    execution: project.execution ?? null,
    traceability: stories.map((s) => ({
      storyId: s.id,
      title: s.title,
      priority: s.priority,
      testCaseIds: cases.filter((c) => c.storyId === s.id).map((c) => c.id)
    }))
  }, null, 2);
}

/** JUnit XML — importable into Jenkins/GitLab/Azure test reporting. */
export function reportJunit(project: Project): string {
  const ex = project.execution;
  const tests = testsForReport(project);
  const failed = tests.filter((t) => t.status === 'failed').length;
  const skipped = tests.filter((t) => t.status === 'skipped').length;
  const total = tests.length;
  const testCases = tests.map((t) => {
    const time = ((t.durationMs ?? 0) / 1000).toFixed(3);
    const opening = `    <testcase classname="${escXml(t.file ?? 'generated')}" name="${escXml(t.title)}" time="${time}">`;
    if (t.status === 'failed') {
      const error = t.error ?? 'Test failed';
      return `${opening}\n      <failure message="${escXml(error.slice(0, 300))}">${escXml(error)}</failure>\n    </testcase>`;
    }
    if (t.status === 'skipped') return `${opening}\n      <skipped/>\n    </testcase>`;
    return `${opening}</testcase>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="${escXml(project.appName ?? project.id)}" tests="${total}" failures="${failed}" skipped="${skipped}" time="${((ex?.stats?.durationMs ?? 0) / 1000).toFixed(1)}">
  <testsuite name="${escXml(project.framework ?? 'tests')}" tests="${total}" failures="${failed}" skipped="${skipped}">
${testCases}
  </testsuite>
</testsuites>`;
}

/** CSV of test cases joined with latest execution status. */
export function reportCsv(project: Project): string {
  const cases = casesOf(project);
  const failures = new Set((project.execution?.failures ?? []).map((f) => f.title));
  // Prefer per-test results mapped by embedded case ID ([TC-001] in titles).
  const byCaseId = new Map<string, string>();
  for (const t of project.execution?.tests ?? []) {
    const cid = caseIdOf(t.title);
    if (cid) byCaseId.set(cid, t.status);
  }
  const rows = [
    ['id', 'title', 'storyId', 'priority', 'type', 'status', 'steps', 'expectedResults'].join(',')
  ];
  for (const c of cases) {
    const mapped = c.id ? byCaseId.get(c.id) : undefined;
    const status = mapped ?? (!project.execution ? 'not-run'
      : failures.has(c.title ?? '') ? 'failed'
      : project.execution.stats ? 'passed' : 'unknown');
    rows.push([
      c.id, c.title, c.storyId, c.priority, c.type, status,
      (c.steps ?? []).join(' | '), (c.expectedResults ?? []).join(' | ')
    ].map(csvCell).join(','));
  }
  return rows.join('\n');
}

/** Markdown report — readable in any repo/PR. */
export function reportMarkdown(project: Project): string {
  const stories = storiesOf(project);
  const cases = casesOf(project);
  const ex = project.execution;
  const lines: string[] = [
    `# QA Report — ${project.appName ?? project.id}`,
    '',
    `- **Target:** ${project.targetUrl ?? '—'}`,
    `- **Framework:** ${project.framework ?? '—'}`,
    `- **Design pattern:** ${project.selection?.designPattern?.replace(/-/g, ' ') ?? '—'}`,
    `- **Language:** ${project.selection?.language ?? '—'}`,
    `- **CI system:** ${project.selection?.ciSystem ?? '—'}`,
    project.pullRequest ? `- **PR:** ${project.pullRequest.url}` : '',
    '',
    '## Summary',
    '',
    `| Stories | Test cases | Passed | Failed | Duration |`,
    `|---|---|---|---|---|`,
    `| ${stories.length} | ${cases.length} | ${ex?.stats?.expected ?? '—'} | ${ex?.stats?.unexpected ?? '—'} | ${ex?.stats ? (ex.stats.durationMs / 1000).toFixed(1) + 's' : '—'} |`,
    ''
  ];
  if (ex?.failures?.length) {
    lines.push('## Failures', '');
    for (const f of ex.failures) {
      lines.push(`- **${f.title}** (${f.file ?? 'unknown'})`, `  \`\`\`\n  ${(f.error ?? '').slice(0, 600)}\n  \`\`\``);
    }
    lines.push('');
  }
  lines.push('## Traceability', '', '| Story | Cases |', '|---|---|');
  for (const s of stories) {
    lines.push(`| ${s.id} — ${s.title ?? ''} | ${cases.filter((c) => c.storyId === s.id).map((c) => c.id).join(', ') || '—'} |`);
  }
  lines.push('', '## Generated files', '');
  for (const f of [...(project.scripts ?? []), ...(project.ci ?? [])]) lines.push(`- \`${f.path}\``);
  return lines.filter((l) => l !== undefined).join('\n');
}

/* ------------------------------ Allure ---------------------------------- */

export interface AllureAttachmentRef {
  /** Result-file uuid the attachment belongs to. */
  uuid: string;
  /** Filename inside allure-results/ that the result JSON references. */
  source: string;
  /** Artifact name under data/artifacts/<projectId>/ to embed. */
  artifact: string;
  type: string;
}

export interface AllureOutput {
  files: Array<{ name: string; content: string }>;
  attachments: AllureAttachmentRef[];
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
function historyHash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0');
}
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webm: 'video/webm', mp4: 'video/mp4', zip: 'application/zip' };

/**
 * Generates Allure-compatible result files (allure-results/*.json) from the
 * last execution. Render with `npx allure generate allure-results -o report`
 * or open in any Allure-compatible CI reporting plugin.
 */
export function allureResults(project: Project): AllureOutput {
  const ex = project.execution;
  const ranAt = ex?.ranAt ? Date.parse(ex.ranAt) : Date.now();
  const totalMs = ex?.durationMs ?? ex?.stats?.durationMs ?? 0;
  const tests = testsForReport(project);

  const artifacts = ex?.artifacts ?? [];
  const shots = artifacts.filter((a) => a.kind === 'screenshot');
  const usedArtifacts = new Set<string>();
  const attachments: AllureAttachmentRef[] = [];
  const files: AllureOutput['files'] = [];

  const categories = {
    uuid: randomUUID(),
    categories: [
      { name: 'Product defect', matchedStatuses: ['failed'] },
      { name: 'Test defect', matchedStatuses: ['broken'] },
      { name: 'Outdated test', matchedStatuses: ['broken'] }
    ]
  };
  files.push({ name: 'allure-results/categories.json', content: JSON.stringify(categories, null, 2) });
  files.push({
    name: 'allure-results/environment.properties',
    content: [
      `app=${project.appName ?? project.id}`,
      `target=${project.targetUrl ?? ''}`,
      `framework=${project.framework ?? ''}`,
      `language=${project.selection?.language ?? ''}`,
      `executedAt=${ex?.ranAt ?? ''}`
    ].join('\n')
  });

  for (const [i, t] of tests.entries()) {
    const uuid = randomUUID();
    const fullName = [t.file, t.title].filter(Boolean).join(' › ') || t.title;
    const status = t.status === 'failed' ? 'failed' : t.status === 'skipped' ? 'skipped' : t.status === 'flaky' ? 'broken' : 'passed';
    const durationMs = t.durationMs ?? (tests.length ? Math.round(totalMs / tests.length) : 0);
    const fileLabels = [
      { name: 'suite', value: t.file ?? 'generated' },
      { name: 'subSuite', value: project.appName ?? project.id },
      { name: 'host', value: 'local' },
      { name: 'thread', value: 'main' },
      { name: 'framework', value: project.framework ?? 'unknown' },
      // Tag carries the test-case ID when the spec title embeds it ([TC-001]).
      ...(caseIdOf(t.title) ? [{ name: 'tag', value: `case:${caseIdOf(t.title)}` }] : [])
    ];

    // Best-effort match a failure screenshot artifact to this test.
    const attRefs: Array<{ name: string; source: string; type: string }> = [];
    if (status === 'failed' && shots.length) {
      const want = slug(`${t.file ?? ''} ${t.title}`);
      const match = shots.find((a) => !usedArtifacts.has(a.name) && want && slug(a.label).split('-').some((w) => w.length > 3 && want.includes(w)));
      const art = match ?? shots.find((a) => !usedArtifacts.has(a.name));
      if (art) {
        usedArtifacts.add(art.name);
        const ext = art.name.split('.').pop() ?? 'png';
        const source = `${uuid}-0.${ext}`;
        const mime = MIME[ext] ?? 'application/octet-stream';
        attRefs.push({ name: art.kind, source, type: mime });
        attachments.push({ uuid, source, artifact: art.name, type: mime });
      }
    }

    const result = {
      uuid,
      historyId: historyHash(fullName),
      testCaseId: uuid,
      fullName,
      labels: fileLabels,
      links: [],
      name: t.title,
      status,
      statusDetails: t.error || status !== 'passed'
        ? { known: status === 'failed', message: (t.error ?? `Test ${status}`).slice(0, 2000), trace: t.error ?? '' }
        : undefined,
      stage: 'finished',
      steps: [],
      attachments: attRefs,
      parameters: [],
      start: ranAt + i,
      stop: ranAt + i + durationMs
    };
    files.push({ name: `allure-results/${uuid}-result.json`, content: JSON.stringify(result, null, 2) });
  }

  return { files, attachments };
}

export interface MochawesomeTest {
  title: string;
  fullTitle: string;
  timedOut: boolean;
  duration: number;
  state: 'passed' | 'failed' | 'pending';
  speed: 'fast' | 'medium' | 'slow';
  pass: boolean;
  fail: boolean;
  pending: boolean;
  context: null;
  code: string;
  err: { message: string; estack: string; diff: string };
  uuid: string;
  parentUUID: string;
  isHook: boolean;
  skipped: boolean;
}

export interface MochawesomeReport {
  stats: {
    suites: number;
    tests: number;
    passes: number;
    pending: number;
    failures: number;
    start: string;
    end: string;
    duration: number;
    testsRegistered: number;
    passPercent: number;
    pendingPercent: number;
    other: number;
    hasOther: boolean;
    skipped: number;
  };
  results: Array<Record<string, unknown>>;
}

/** Build Mochawesome's JSON schema from the normalized execution results. */
export function mochawesomeReportData(project: Project): MochawesomeReport {
  const tests = testsForReport(project);
  const startedAt = project.execution?.ranAt
    ? Date.parse(project.execution.ranAt) - (project.execution.durationMs ?? 0)
    : Date.now() - (project.execution?.durationMs ?? 0);
  const start = new Date(startedAt).toISOString();
  const end = new Date(startedAt + (project.execution?.durationMs ?? 0)).toISOString();
  const suiteUuid = randomUUID();
  const mochawesomeTests: MochawesomeTest[] = tests.map((test) => {
    const failed = test.status === 'failed';
    const pending = test.status === 'skipped';
    const duration = test.durationMs ?? 0;
    const error = test.error ?? '';
    return {
      title: test.title,
      fullTitle: [test.file, test.title].filter(Boolean).join(' '),
      timedOut: false,
      duration,
      state: failed ? 'failed' : pending ? 'pending' : 'passed',
      speed: duration < 100 ? 'fast' : duration < 1000 ? 'medium' : 'slow',
      pass: !failed && !pending,
      fail: failed,
      pending,
      context: null,
      code: '',
      err: { message: error, estack: error, diff: '' },
      uuid: randomUUID(),
      parentUUID: suiteUuid,
      isHook: false,
      skipped: pending
    };
  });
  const passes = mochawesomeTests.filter((test) => test.pass);
  const failures = mochawesomeTests.filter((test) => test.fail);
  const pending = mochawesomeTests.filter((test) => test.pending);
  const skipped = mochawesomeTests.filter((test) => test.skipped);
  const duration = mochawesomeTests.reduce((sum, test) => sum + test.duration, 0);
  const count = mochawesomeTests.length;
  const suite = {
    uuid: suiteUuid,
    title: project.appName ?? 'QA execution',
    fullFile: '',
    file: '',
    beforeHooks: [],
    afterHooks: [],
    tests: mochawesomeTests,
    suites: [],
    passes,
    failures,
    pending,
    skipped,
    duration,
    root: true,
    rootEmpty: count === 0,
    _timeout: 0
  };

  return {
    stats: {
      suites: count ? 1 : 0,
      tests: count,
      passes: passes.length,
      pending: pending.length,
      failures: failures.length,
      start,
      end,
      duration,
      testsRegistered: count,
      passPercent: count ? (passes.length / count) * 100 : 0,
      pendingPercent: count ? (pending.length / count) * 100 : 0,
      other: 0,
      hasOther: false,
      skipped: skipped.length
    },
    results: [suite]
  };
}
