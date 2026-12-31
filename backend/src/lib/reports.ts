import type { Project } from './store.js';

interface Case {
  id?: string; title?: string; storyId?: string; priority?: string; type?: string;
  preconditions?: string[]; steps?: string[]; expectedResults?: string[];
}

function casesOf(project: Project): Case[] {
  return ((project.testCases as { testCases?: Case[] })?.testCases) ?? [];
}
function storiesOf(project: Project) {
  return Array.isArray(project.stories) ? (project.stories as Array<{ id?: string; title?: string; priority?: string }>) : [];
}
function escXml(s: unknown): string {
  return String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]!));
}
function csvCell(s: unknown): string {
  const v = String(s ?? '');
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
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
  const failures = ex?.failures ?? [];
  const passed = ex?.stats?.expected ?? 0;
  const failed = ex?.stats?.unexpected ?? 0;
  const skipped = ex?.stats?.skipped ?? 0;
  const total = passed + failed + skipped;
  const cases = casesOf(project);
  const caseTitle = (t: string) => cases.find((c) => c.title && t.includes(c.title))?.id ?? '';

  const failureCases = failures.map((f) => {
    const cid = caseTitle(f.title);
    return `    <testcase classname="${escXml(f.file ?? 'generated')}" name="${escXml(f.title)}" time="0">\n      <failure message="${escXml((f.error ?? '').slice(0, 300))}">${escXml(f.error)}</failure>\n    </testcase>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="${escXml(project.appName ?? project.id)}" tests="${total}" failures="${failed}" skipped="${skipped}" time="${((ex?.stats?.durationMs ?? 0) / 1000).toFixed(1)}">
  <testsuite name="${escXml(project.framework ?? 'tests')}" tests="${total}" failures="${failed}" skipped="${skipped}">
${failureCases}
${Array.from({ length: Math.max(passed, 0) }, (_, i) => `    <testcase classname="generated" name="passed-${i + 1}" time="0"/>`).join('\n')}
  </testsuite>
</testsuites>`;
}

/** CSV of test cases joined with latest execution status. */
export function reportCsv(project: Project): string {
  const cases = casesOf(project);
  const failures = new Set((project.execution?.failures ?? []).map((f) => f.title));
  const rows = [
    ['id', 'title', 'storyId', 'priority', 'type', 'status', 'steps', 'expectedResults'].join(',')
  ];
  for (const c of cases) {
    const status = !project.execution ? 'not-run'
      : failures.has(c.title ?? '') ? 'failed'
      : project.execution.stats ? 'passed' : 'unknown';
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
