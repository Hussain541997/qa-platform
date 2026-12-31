import { complete } from './llm.js';
import { parseJsonLenient } from './jsonfix.js';
import { captureDomSnapshots } from './domprobe.js';
import type { Project } from './store.js';
import type { RepoAnalysis } from './repo.js';
import type { RecommendationInput } from './recommend.js';
import type { GeneratedFile } from './store.js';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function requirePrd(project: Project): string {
  if (!project.prd) throw new Error('Upload a PRD first');
  return project.prd.text;
}

function extractJson(text: string): unknown {
  return parseJsonLenient(text);
}

async function askJson(project: Project, prompt: string, mock: () => string): Promise<unknown> {
  const { text, mocked } = await complete(prompt, mock);
  if (mocked) return JSON.parse(mock());
  try {
    return extractJson(text);
  } catch {
    // Model returned prose — wrap it rather than failing the pipeline.
    return { raw: text, parseError: true };
  }
}

/* ------------------------- syntax validation ------------------------- */

interface SyntaxCheck { ok: boolean; errors: string[] }

let tsModule: typeof import('typescript') | null | undefined;
function getTs(): typeof import('typescript') | null {
  if (tsModule !== undefined) return tsModule;
  try {
    tsModule = require('typescript') as typeof import('typescript');
  } catch {
    tsModule = null;
  }
  return tsModule;
}

/** Syntactic check only — catches unbalanced braces, bad escapes, stray tokens. */
export function checkSyntax(file: GeneratedFile): SyntaxCheck {
  // Only JS/TS files are parse-checked — Java/Python/C# would all "fail".
  if (!/\.[cm]?[jt]sx?$/.test(file.path)) return { ok: true, errors: [] };
  const ts = getTs();
  if (!ts) return { ok: true, errors: [] };
  const result = ts.transpileModule(file.content, {
    fileName: file.path,
    reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.Preserve }
  });
  const errors = (result.diagnostics ?? [])
    .filter((d) => d.category === ts.DiagnosticCategory.Error)
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' '));
  return { ok: errors.length === 0, errors };
}

const prdExcerpt = (p: Project) => requirePrd(p).slice(0, 24_000);

/** Short codebase context injected into generation prompts when a repo was analyzed. */
function repoContext(project: Project): string {
  const repo = project.repo as RepoAnalysis | undefined;
  if (!repo || repo.error) return '';
  const parts: string[] = [];
  if (repo.detectedFrameworks?.length) parts.push(`frameworks: ${repo.detectedFrameworks.join(', ')}`);
  if (repo.signals?.ciSystems?.length) parts.push(`CI: ${repo.signals.ciSystems.join(', ')}`);
  if (repo.signals?.keyFiles?.length) parts.push(`key files: ${repo.signals.keyFiles.slice(0, 15).join(', ')}`);
  if (repo.signals?.languages?.length) parts.push(`languages: ${repo.signals.languages.join(', ')}`);
  // Surface test-relevant dependencies so generated code uses the repo's
  // actual libraries (http clients, UI frameworks, assertion libs) — not guesses.
  const pkg = repo.packageJson as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | undefined;
  if (pkg) {
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    const interesting = Object.keys(deps)
      .filter((d) => /playwright|cypress|jest|vitest|selenium|test|axios|supertest|node-fetch|react|vue|angular|svelte|testing-library|graphql|prisma|next|nuxt|express|fastify|nestjs/i.test(d))
      .slice(0, 25);
    if (interesting.length) parts.push(`package deps: ${interesting.join(', ')}`);
  }
  if (!parts.length) return '';
  return `\nCODEBASE CONTEXT (analyzed repository — align terminology, flows and technical details with it):\n${parts.join('\n')}\n`;
}

/* ---------------------------------- stories ---------------------------------- */

interface StoryShape { id?: string; title?: string; story?: string }

function renumberStories(stories: StoryShape[]): StoryShape[] {
  return stories.map((s, i) => ({ ...s, id: `US-${String(i + 1).padStart(3, '0')}` }));
}

export async function generateStories(project: Project): Promise<unknown> {
  const prd = prdExcerpt(project);

  /* Pass 1 — exhaustive feature/requirement inventory. Everything downstream
     is checked against this list so nothing in the PRD gets missed. */
  const inventoryPrompt = `You are a senior QA analyst. Read the PRD below and produce a COMPLETE inventory of every testable feature, user capability, workflow and requirement.

Rules:
- Be exhaustive: every PRD section, screen, flow, field, rule and constraint maps to at least one inventory item. Include implicit concerns the PRD implies but does not spell out — input validation, error handling, empty states, loading states, permissions/roles, boundary values, responsive/mobile behavior, accessibility, session/state persistence, and non-functional requirements (performance, security, usability).
- Do not summarize — granularity matters. "Login" is not enough; "Login rejects wrong password with error message" is.
- Return ONLY JSON: { "features": [{ "id": "F-001", "title": "...", "detail": "..." }] }
${repoContext(project)}
PRD:
"""
${prd}
"""`;

  const inventoryRaw = await askJson(project, inventoryPrompt, () =>
    JSON.stringify({ features: [{ id: 'F-001', title: 'Core happy path', detail: 'Primary feature works end to end' }] })
  ) as { features?: Array<{ id?: string; title?: string; detail?: string }>; parseError?: boolean };
  const features = inventoryRaw?.features ?? [];
  const inventoryJson = JSON.stringify(features);

  /* Pass 2 — stories covering every inventory item, granularly. */
  const storiesPrompt = `You are a senior QA analyst. Below is a PRD and a COMPLETE feature inventory extracted from it. Write user stories that cover EVERY inventory item — no gaps.

Rules:
- Format each story as: "As a <role>, I want <capability>, so that <benefit>".
- Include an "acceptanceCriteria" array of 3-6 testable Given/When/Then-style criteria per story.
- Include "priority" (P0/P1/P2) and a short "rationale".
- Aim for comprehensive, granular coverage: typically 10-25 stories for a mid-size PRD. Split broad features into small independently-testable stories — one user capability per story. Cross-check each inventory item (F-xxx) against your stories before finishing; every item needs at least one story.
- Cover functional, validation/error, boundary, empty-state, permission and non-functional concerns.
- Return ONLY a JSON array: [{ "id": "US-001", "title": "...", "story": "...", "acceptanceCriteria": [...], "priority": "P0", "rationale": "..." }]
${repoContext(project)}
FEATURE INVENTORY (must all be covered):
${inventoryJson}

PRD:
"""
${prd}
"""`;

  const storiesRaw = await askJson(project, storiesPrompt, () =>
    JSON.stringify([{
      id: 'US-001',
      title: 'Core happy path',
      story: `As a user, I want to ${project.appName ?? 'use the application'} so that I can accomplish the primary goal described in the PRD.`,
      acceptanceCriteria: [
        'User can access the primary feature from the main entry point',
        'Feature completes successfully with valid input',
        'Success feedback is displayed to the user'
      ],
      priority: 'P0',
      rationale: 'Mock output — set an LLM API key for real generation.'
    }])
  ) as StoryShape[] | { raw?: string; parseError?: boolean };

  let stories: StoryShape[] = Array.isArray(storiesRaw)
    ? storiesRaw
    : ((storiesRaw as { raw?: string })?.raw ? [] : []);

  /* Pass 3 — gap analysis: ask the model what the inventory has that the
     stories still miss, then generate stories only for those gaps. */
  if (features.length && stories.length) {
    const gapPrompt = `You are a senior QA analyst auditing test coverage. Given the feature inventory and the user stories already written, list testable capabilities that NO story covers.

Rules:
- Check every inventory item against the story titles/descriptions.
- Include implicit gaps (validation, errors, empty states, permissions, boundaries, NFRs).
- Return ONLY JSON: { "missing": [{ "title": "...", "detail": "..." }] } — an empty array if coverage is complete.
FEATURE INVENTORY:
${inventoryJson}

EXISTING STORIES:
${JSON.stringify(stories.map((s) => ({ id: s.id, title: s.title, story: s.story }))).slice(0, 30_000)}`;

    const gaps = await askJson(project, gapPrompt, () => JSON.stringify({ missing: [] })) as
      { missing?: Array<{ title?: string; detail?: string }> } | undefined;
    const missing = gaps?.missing ?? [];

    if (missing.length) {
      const gapStoriesPrompt = `You are a senior QA analyst. Write user stories for the MISSING capabilities below — capabilities present in the PRD feature inventory that existing stories do not cover.

Rules:
- Format each story as: "As a <role>, I want <capability>, so that <benefit>".
- Include an "acceptanceCriteria" array of 3-6 testable criteria, "priority" (P0/P1/P2) and "rationale".
- One small independently-testable story per missing capability.
- Return ONLY a JSON array: [{ "title": "...", "story": "...", "acceptanceCriteria": [...], "priority": "P0", "rationale": "..." }]
${repoContext(project)}
MISSING CAPABILITIES:
${JSON.stringify(missing)}

PRD:
"""
${prd.slice(0, 12_000)}
"""`;
      const gapRaw = await askJson(project, gapStoriesPrompt, () => '[]') as StoryShape[] | undefined;
      if (Array.isArray(gapRaw) && gapRaw.length) {
        stories = [...stories, ...gapRaw];
      }
    }
  }

  project.stories = renumberStories(stories);
  return project.stories;
}

/* ------------------------------- scenarios/cases ------------------------------ */

export async function generateTestCases(project: Project): Promise<unknown> {
  const storiesArr = Array.isArray(project.stories) ? (project.stories as Array<{ id?: string }>) : [];
  const promptFor = (storiesJson: string) => `You are a QA test designer. Given these user stories, produce test scenarios and detailed test cases.

Apply these techniques systematically per story:
- Equivalence partitioning (valid/invalid input classes)
- Boundary value analysis (min-1, min, max, max+1, empty)
- Decision tables for multi-condition rules
- State transitions where relevant
- Negative / validation errors
- Happy path

Return ONLY JSON:
{
  "scenarios": [{ "id": "SC-001", "storyId": "US-001", "title": "...", "description": "...", "technique": "happy-path|negative|boundary|state-transition" }],
  "testCases": [{ "id": "TC-001", "scenarioId": "SC-001", "storyId": "US-001", "title": "...", "preconditions": [...], "steps": ["1. ...", "2. ..."], "expectedResults": [...], "priority": "P0|P1|P2", "type": "functional|negative|boundary|regression" }]
}
CRITICAL: produce 3-8 test cases PER story — for the stories given, expect dozens of cases total, not one per story. Make steps concrete and automatable.
${repoContext(project)}
USER STORIES:
${storiesJson}`;

  const mock = () => JSON.stringify({
    scenarios: [{ id: 'SC-001', storyId: 'US-001', title: 'Primary flow works', description: 'User completes the main task successfully', technique: 'happy-path' }],
    testCases: [{
      id: 'TC-001', scenarioId: 'SC-001', storyId: 'US-001',
      title: 'Complete the primary flow with valid data',
      preconditions: ['User is on the application home page', 'User is authenticated if required'],
      steps: ['1. Navigate to the feature under test', '2. Enter valid data', '3. Submit the form', '4. Verify the success state'],
      expectedResults: ['Success message is displayed', 'Data is persisted and visible after reload'],
      priority: 'P0', type: 'functional'
    }]
  });

  // Large story sets are chunked (6 stories/call, parallel) so each LLM
  // response stays small enough to avoid truncation — then merged with
  // globally renumbered scenario/case IDs.
  if (storiesArr.length > 8) {
    const chunks: typeof storiesArr[] = [];
    for (let i = 0; i < storiesArr.length; i += 6) chunks.push(storiesArr.slice(i, i + 6));
    const results = await Promise.all(
      chunks.map((c) => askJson(project, promptFor(JSON.stringify(c)), mock))
    );
    const scenarios: Array<Record<string, unknown>> = [];
    const cases: Array<Record<string, unknown>> = [];
    let scN = 1;
    let tcN = 1;
    for (const r of results) {
      const obj = r as { scenarios?: Array<Record<string, unknown>>; testCases?: Array<Record<string, unknown>>; parseError?: boolean };
      if (obj?.parseError || (!obj?.scenarios && !obj?.testCases)) continue;
      const scMap = new Map<string, string>();
      for (const s of obj.scenarios ?? []) {
        const nid = `SC-${String(scN++).padStart(3, '0')}`;
        if (s.id) scMap.set(String(s.id), nid);
        scenarios.push({ ...s, id: nid });
      }
      for (const c of obj.testCases ?? []) {
        cases.push({
          ...c,
          id: `TC-${String(tcN++).padStart(3, '0')}`,
          scenarioId: c.scenarioId ? (scMap.get(String(c.scenarioId)) ?? c.scenarioId) : c.scenarioId
        });
      }
    }
    if (cases.length) {
      project.testCases = { scenarios, testCases: cases };
      return project.testCases;
    }
    // All chunks failed — fall through to a single-shot attempt.
  }

  project.testCases = await askJson(
    project,
    promptFor(JSON.stringify(project.stories ?? []).slice(0, 20_000)),
    mock
  );
  return project.testCases;
}

/* --------------------------------- scripts ----------------------------------- */

const FRAMEWORK_GUIDANCE: Record<string, string> = {
  Playwright: `Generate TypeScript Playwright tests using the Page Object Model:
- One spec file per scenario group under tests/e2e/
- Page objects under src/pages/ extending a BasePage
- Fixtures under src/fixtures/ via test.extend
- Tags in test titles: @smoke @regression @api etc.
- Use getByRole/getByLabel/getByPlaceholder/getByTestId — NEVER brittle CSS/XPath unless unavoidable
- Meaningful assertions on visible state, URL, and API responses`,
  Cypress: `Generate Cypress + JavaScript/TypeScript tests:
- Specs under cypress/e2e/
- Custom commands under cypress/support/commands.ts
- Use cy.get with data-testid attributes, cy.contains, role-based queries
- Assertions with cy.should('be.visible'), cy.url().should('include', ...)`,
  Selenium: `Generate Java + Selenium WebDriver tests using Page Object Model:
- Page classes under src/main/java/pages/ with @FindBy locators
- Tests under src/test/java/ with TestNG or JUnit 5
- Explicit waits via WebDriverWait — never Thread.sleep
- Assertions with AssertJ`,
  'REST Assured': `Generate Java REST Assured tests:
- Specs under src/test/java/api/
- Given/When/Then style with RestAssured.given().when().then()
- Status code, schema (JsonSchema), and field assertions`,
  pytest: `Generate Python pytest tests:
- Specs under tests/ with fixtures in conftest.py
- Use Playwright for Python or requests/httpx for API tests
- Assertions with plain assert and pytest markers`,
  Appium: `Generate Java/Python Appium tests for mobile:
- Page objects per screen
- Explicit waits, accessibility id locators preferred`
};

const PATTERN_GUIDANCE: Record<string, string> = {
  'page-object-model': `DESIGN PATTERN — Page Object Model:
- Every page/screen gets a page object class with locators as fields and actions as methods
- Specs contain ONLY test flow + assertions; all interaction goes through page objects
- Page objects extend a shared BasePage with common helpers (goto, waitForLoad)` ,
  'screenplay': `DESIGN PATTERN — Screenplay/Journey style:
- Model the app as "actors" (user roles) performing "tasks" (business goals) using "questions" (assertions)
- Specs read like acceptance criteria: actor.attemptsTo(task).then(questions)
- Keep page-level mechanics inside tasks/questions, not in specs`,
  'linear': `DESIGN PATTERN — Linear/Imperative:
- Specs are self-contained: navigate, interact, assert in one readable flow per test
- Extract only truly shared helpers (login, data builders) — no page-object layer required`
};

const LANGUAGE_GUIDANCE: Record<string, string> = {
  typescript: 'Write all test code in TypeScript with strict typing.',
  javascript: 'Write all test code in JavaScript (ES modules).',
  java: 'Write all test code in Java.',
  python: 'Write all test code in Python.',
  csharp: 'Write all test code in C#.'
};

export async function generateScripts(project: Project, framework: string, repo?: RepoAnalysis): Promise<GeneratedFile[]> {
  const guidance = FRAMEWORK_GUIDANCE[framework] ?? FRAMEWORK_GUIDANCE['Playwright'];
  const selection = project.selection ?? {};
  const patternKey = selection.designPattern ?? 'page-object-model';
  const languageKey = selection.language ?? 'typescript';
  const optionsBlock = [
    `DESIGN PATTERN: ${patternKey.replace(/-/g, ' ')}`,
    PATTERN_GUIDANCE[patternKey] ?? PATTERN_GUIDANCE['page-object-model'],
    `LANGUAGE: ${languageKey}`,
    LANGUAGE_GUIDANCE[languageKey] ?? ''
  ].filter(Boolean).join('\n');
  const repoCtx = repo && !repo.error
    ? `Repository signals: detected frameworks [${repo.detectedFrameworks.join(', ')}], CI: [${repo.signals.ciSystems.join(', ')}], key files: [${repo.signals.keyFiles.join(', ')}]. Match the repo's existing conventions.` +
      (repo.snippets?.length
        ? `\n\nEXISTING TEST/PAGE CODE (reuse their locator strategies, fixtures and naming):\n` +
          repo.snippets.map((s) => `--- ${s.path} ---\n${s.content.slice(0, 3000)}`).join('\n\n')
        : '')
    : '';

  const allCases = (project.testCases as { testCases?: unknown[] })?.testCases ?? [];

  // Ground-truth DOM: probe the live app so locators match REAL elements.
  const domContext = await captureDomSnapshots(project.targetUrl, ['/']).catch(() => '');

  const domBlock = domContext
    ? `\nLIVE DOM SNAPSHOT (real elements on the target app — choose locators that match these names/roles/placeholders exactly):\n${domContext}\n`
    : '';

  const locatorRules = `LOCATOR RULES (critical — most failures come from wrong locators):
- Use the DOM snapshot above as ground truth. Inputs often have placeholder text but NO accessible name — prefer getByPlaceholder('...') or getByLabel('...') over getByRole for form fields.
- For buttons/links prefer getByRole('button'|'link', { name: '...' }) with the EXACT visible text from the snapshot.
- Never guess locator names — only use strings that appear in the DOM snapshot, test case steps, or PRD.
- Add explicit waits where flows navigate or load data: await expect(locator).toBeVisible() before interacting.
- Escape backslashes correctly inside JSON strings (regex literals like /cart\\.html/ need double backslashes in JSON).`;

  /* ---- Phase A: shared support files (page objects, fixtures, helpers) ---- */
  const casesSummary = JSON.stringify({ testCases: allCases }).slice(0, 24_000);
  const supportPrompt = `You are a staff SDET architecting the shared test infrastructure for an automated suite.

FRAMEWORK: ${framework}
${guidance}
${optionsBlock}
${repoCtx}
${domBlock}
TEST CASES (all cases the suite must cover):
${casesSummary}

TASK: Generate ONLY the shared support files — NO spec/test files. This means:
- Page objects / components (one per screen or logical area)
- Fixtures, helpers, base page/classes, API clients as appropriate for ${framework}

${locatorRules}

Output ONLY a JSON array of files: [{ "path": "relative/path.ext", "content": "...file contents..." }]
Keep code complete and runnable — no placeholders like TODO. Every export a spec might need must be defined here.`;

  const supportResult = await askJson(project, supportPrompt, () => '[]');
  const supportFiles: GeneratedFile[] = Array.isArray(supportResult)
    ? (supportResult as GeneratedFile[]).filter(
        (f) => f && typeof f.path === 'string' && typeof f.content === 'string' && !/\.(spec|test)\.[jt]sx?$/.test(f.path)
      )
    : [];

  const supportManifest = supportFiles.length
    ? `\nSHARED SUPPORT FILES (already generated — import from these EXACT paths and use ONLY the exports defined in them; do NOT redefine or rename them):\n` +
      supportFiles.map((f) => `--- ${f.path} ---\n${f.content.slice(0, 8000)}`).join('\n\n')
    : '';

  /* ---- Phase B: spec files in parallel chunks ---- */
  const CHUNK = 15;
  const chunks: unknown[][] = [];
  for (let i = 0; i < Math.max(allCases.length, 1); i += CHUNK) {
    chunks.push(allCases.slice(i, i + CHUNK));
  }

  const results = await Promise.allSettled(
    chunks.map(async (chunk) => {
      const cases = JSON.stringify({ testCases: chunk }).slice(0, 20_000);
      const prompt = `You are a staff SDET generating production-quality automated tests.

FRAMEWORK: ${framework}
${guidance}
${optionsBlock}
${repoCtx}
${domBlock}${supportManifest}
TEST CASES (JSON subset — generate specs covering ONLY these cases):
${cases}

TASK: Generate ONLY spec/test files (e.g. *.spec.ts) — support files already exist, do NOT regenerate them.
${locatorRules}
- Every spec file must be self-contained runnable TypeScript: import { test, expect } from '@playwright/test' and import page objects/fixtures from the SHARED SUPPORT FILES above using correct relative paths.
- Cover every test case listed — one test() per case (or grouped describe blocks per scenario).
- CRITICAL: prefix every test title with its case ID in brackets, e.g. test('[TC-001] Login with valid credentials', ...). This ID links execution results back to the test case for traceability.
- Output ONLY a JSON array of files: [{ "path": "relative/path.ext", "content": "...file contents..." }]
Keep code complete and runnable — no placeholders like TODO or "...".`;

      const mock = () => JSON.stringify([
        {
          path: `tests/generated/${(project.appName ?? 'app').toLowerCase().replace(/\s+/g, '-')}.spec.ts`,
          content: `import { test, expect } from '@playwright/test';\n\n// Generated by QA Platform — review before merging.\n\ntest.describe('Generated suite', () => {\n  test('placeholder', async ({ page }) => {\n    await page.goto('/');\n    await expect(page).toHaveTitle(/.+/);\n  });\n});\n`
        }
      ]);

      // One retry when the model returns nothing usable — empty chunks used
      // to silently drop their cases from the suite.
      for (let attempt = 0; attempt < 2; attempt++) {
        const out = await askJson(project, prompt, mock);
        if (Array.isArray(out) && out.length) return out as GeneratedFile[];
      }
      return [] as GeneratedFile[];
    })
  );

  const files: GeneratedFile[] = [...supportFiles];
  const pathCounts = new Map<string, number>();
  for (const settled of results) {
    if (settled.status !== 'fulfilled') continue;
    const batch = Array.isArray(settled.value)
      ? (settled.value as GeneratedFile[]).filter((f) => f && typeof f.path === 'string' && typeof f.content === 'string')
      : [];
    for (const f of batch) {
      const isSpec = /\.(spec|test)\.[jt]sx?$/.test(f.path);
      const count = pathCounts.get(f.path) ?? 0;
      pathCounts.set(f.path, count + 1);
      if (isSpec && count > 0) {
        // Same spec emitted by multiple chunks — keep both as separate files
        // (appending would duplicate imports and break compilation).
        const m = f.path.match(/^(.*)(\.[^.]+)$/);
        const stem = m ? m[1] : f.path;
        const ext = m ? m[2] : '';
        files.push({ ...f, path: `${stem}.part${count + 1}${ext}` });
      } else if (!isSpec && count > 0) {
        // Specs must not redefine support files — drop duplicates.
        continue;
      } else {
        files.push(f);
      }
    }
  }

  /* ---- Coverage repair: specs must reference every case ID ([TC-xxx]).
     Cases the model skipped get one dedicated generation pass. ---- */
  const caseIds = allCases
    .map((c) => (c as { id?: string }).id)
    .filter((id): id is string => !!id && /^TC-\d+$/i.test(id));
  if (caseIds.length) {
    const specText = files.filter((f) => /\.(spec|test)\.[jt]sx?$/.test(f.path)).map((f) => f.content).join('\n');
    const covered = new Set((specText.match(/TC-\d{3,}/gi) ?? []).map((s) => s.toUpperCase()));
    const missing = caseIds.filter((id) => !covered.has(id.toUpperCase()));
    if (missing.length && missing.length <= 30) {
      const missingCases = allCases.filter((c) => missing.includes(String((c as { id?: string }).id)));
      const repairPrompt = `You are a staff SDET. Generate spec/test files covering the test cases below that were missed by a previous generation pass.

FRAMEWORK: ${framework}
${guidance}
${optionsBlock}
${repoCtx}
${domBlock}${supportManifest}
MISSED TEST CASES (generate specs for ONLY these):
${JSON.stringify({ testCases: missingCases }).slice(0, 20_000)}

TASK: Output ONLY a JSON array of spec files: [{ "path": "relative/path.ext", "content": "..." }]
${locatorRules}
- Prefix every test title with its case ID in brackets: test('[TC-001] ...', ...)
- Import page objects/fixtures from the SHARED SUPPORT FILES using correct relative paths — do NOT redefine them.
- Complete runnable code, no placeholders.`;
      const repaired = await askJson(project, repairPrompt, () => '[]');
      if (Array.isArray(repaired)) {
        for (const f of repaired as GeneratedFile[]) {
          if (f && typeof f.path === 'string' && typeof f.content === 'string' && /\.(spec|test)\.[jt]sx?$/.test(f.path)) {
            const count = pathCounts.get(f.path) ?? 0;
            pathCounts.set(f.path, count + 1);
            files.push(count > 0 ? { ...f, path: f.path.replace(/(\.[^.]+)$/, `.repair${count + 1}$1`) } : f);
          }
        }
      }
    }
  }

  /* ---- Phase C: syntax validation + LLM repair ---- */
  const repaired = await repairSyntaxErrors(files);
  project.scripts = repaired;
  return repaired;
}

/**
 * Parse-check every generated file; send syntax-broken files back to the LLM
 * for a repair pass. Files that still don't parse are dropped — one broken
 * file can abort an entire Playwright run.
 */
export async function repairSyntaxErrors(files: GeneratedFile[]): Promise<GeneratedFile[]> {
  const checked = files.map((f) => ({ file: f, check: checkSyntax(f) }));
  const broken = checked.filter((c) => !c.check.ok);
  if (!broken.length) return files;

  const MAX_REPAIR = 8;
  const targets = broken.slice(0, MAX_REPAIR);
  const detail = targets
    .map((c) => `--- ${c.file.path} ---\nERRORS:\n${c.check.errors.slice(0, 6).map((e) => `- ${e}`).join('\n')}\n\nCONTENT:\n${c.file.content.slice(0, 15_000)}`)
    .join('\n\n');

  const prompt = `You are fixing generated test files that fail to parse. Below are files with their compiler syntax errors.

Return ONLY a JSON array of corrected files: [{ "path": "<same path>", "content": "<full corrected file>" }]
Fix ONLY the syntax errors — preserve all test logic, locators and assertions. Output complete file contents.

${detail}`;

  try {
    const { text, mocked } = await complete(prompt, () => '[]');
    if (mocked) return dropUnparseable(files);
    const parsed = parseJsonLenient(text);
    const fixes = Array.isArray(parsed)
      ? (parsed as GeneratedFile[]).filter((f) => f && typeof f.path === 'string' && typeof f.content === 'string')
      : [];
    const byPath = new Map(fixes.map((f) => [f.path, f.content]));
    return dropUnparseable(files.map((f) => (byPath.has(f.path) ? { ...f, content: byPath.get(f.path)! } : f)));
  } catch {
    return dropUnparseable(files);
  }
}

function dropUnparseable(files: GeneratedFile[]): GeneratedFile[] {
  return files.filter((f) => checkSyntax(f).ok);
}

/* ----------------------------------- CI -------------------------------------- */

export interface CiOptions {
  /** Slack incoming-webhook URL for failure notifications. */
  slackWebhook?: string;
  /** Email recipients for failure notifications (Jenkins/GitLab mail). */
  email?: string;
  /** Cron expression for scheduled runs (GitHub Actions / GitLab CI). */
  schedule?: string;
  /** Run on push to any branch. */
  onPush?: boolean;
  /** Run on pull requests. */
  onPr?: boolean;
  /** Allow manual workflow_dispatch / pipeline trigger. */
  manual?: boolean;
  /** Playwright browser matrix (chromium/firefox/webkit). */
  browsers?: string[];
  /** Deployment environment name for approvals/protection rules. */
  environment?: string;
}

function ghTriggers(o: CiOptions): string {
  const lines: string[] = [];
  if (o.onPush !== false) lines.push('  push:');
  if (o.onPr !== false) lines.push('  pull_request:');
  if (o.schedule) lines.push(`  schedule:\n    - cron: '${o.schedule}'`);
  if (o.manual !== false) lines.push('  workflow_dispatch:');
  return lines.length ? lines.join('\n') + '\n' : '';
}

function slackStep(name: string, webhook: string, ref: string): string {
  if (!webhook) return '';
  return `
      - name: Notify Slack on failure
        if: failure()
        env:
          SLACK_WEBHOOK: ${JSON.stringify(webhook)}
        run: |
          curl -sf -X POST -H 'Content-type: application/json' \\
            --data "{\\"text\\":\\"❌ ${name} failed on \${GITHUB_REPOSITORY} (\${GITHUB_REF_NAME}) — \${GITHUB_SERVER_URL}/\${GITHUB_REPOSITORY}/actions/runs/\${GITHUB_RUN_ID}\\"}" \\
            "$SLACK_WEBHOOK" || true
`;
}

type CiStack = 'node-playwright' | 'node-cypress' | 'python-pytest' | 'jvm-maven';

function stackFor(framework: string): CiStack {
  if (framework === 'Cypress') return 'node-cypress';
  if (framework === 'pytest') return 'python-pytest';
  if (['Selenium', 'REST Assured', 'Appium'].includes(framework)) return 'jvm-maven';
  return 'node-playwright';
}

const STACK_GH: Record<CiStack, { setup: string; test: string }> = {
  'node-playwright': {
    setup: `      - uses: actions/setup-node@v4\n        with:\n          node-version: 20\n          cache: npm\n      - run: npm ci\n      - run: npx playwright install --with-deps \${{ matrix.browser || 'chromium' }}`,
    test: 'npx playwright test --reporter=html'
  },
  'node-cypress': {
    setup: `      - uses: actions/setup-node@v4\n        with:\n          node-version: 20\n          cache: npm\n      - run: npm ci\n      - run: npx cypress install`,
    test: 'npx cypress run'
  },
  'python-pytest': {
    setup: `      - uses: actions/setup-python@v5\n        with:\n          python-version: '3.12'\n      - run: pip install pytest requests httpx`,
    test: 'pytest --junitxml=reports/junit.xml'
  },
  'jvm-maven': {
    setup: `      - uses: actions/setup-java@v4\n        with:\n          distribution: temurin\n          java-version: '17'\n          cache: maven`,
    test: 'mvn -B verify'
  }
};

const STACK_GL_IMAGE: Record<CiStack, string> = {
  'node-playwright': 'mcr.microsoft.com/playwright:v1.49.0-jammy',
  'node-cypress': 'cypress/included:13.0.0',
  'python-pytest': 'python:3.12',
  'jvm-maven': 'maven:3.9-eclipse-temurin-17'
};

const STACK_GL_SCRIPT: Record<CiStack, string> = {
  'node-playwright': '    - npm ci\n    - PLAYWRIGHT_JUNIT_OUTPUT_NAME=reports/junit.xml npx playwright test --reporter=junit,html',
  'node-cypress': '    - npm ci\n    - npx cypress run',
  'python-pytest': '    - pip install pytest requests httpx\n    - pytest --junitxml=reports/junit.xml',
  'jvm-maven': '    - mvn -B verify'
};

const STACK_JENKINS: Record<CiStack, string> = {
  'node-playwright': "        sh 'npm ci'\n        sh 'npx playwright install --with-deps chromium'\n        sh 'PLAYWRIGHT_JUNIT_OUTPUT_NAME=reports/junit.xml npx playwright test --reporter=junit,html'",
  'node-cypress': "        sh 'npm ci'\n        sh 'npx cypress install'\n        sh 'npx cypress run'",
  'python-pytest': "        sh 'pip install pytest requests httpx'\n        sh 'pytest --junitxml=reports/junit.xml'",
  'jvm-maven': "        sh 'mvn -B verify'"
};

export function generateCi(project: Project, ciSystem: string, framework: string, opts: CiOptions = {}): GeneratedFile[] {
  const name = project.appName ?? 'app';
  const stack = stackFor(framework);
  const browsers = (opts.browsers?.length ? opts.browsers : ['chromium']).filter((b) => ['chromium', 'firefox', 'webkit'].includes(b));
  const useMatrix = stack === 'node-playwright' && browsers.length > 1;
  const matrixYaml = useMatrix
    ? `    strategy:\n      fail-fast: false\n      matrix:\n        browser: [${browsers.join(', ')}]\n`
    : '';
  const pwTest = useMatrix ? 'npx playwright test --project=${{ matrix.browser }} --reporter=html' : STACK_GH[stack].test;
  const testCmd = stack === 'node-playwright' ? pwTest : STACK_GH[stack].test;
  const envLine = opts.environment ? `    environment: ${opts.environment}\n` : '';
  const artifactPaths = stack === 'node-cypress' ? ['cypress/results/', 'cypress/videos/', 'cypress/screenshots/']
    : stack === 'python-pytest' ? ['reports/', 'allure-results/']
    : stack === 'jvm-maven' ? ['target/surefire-reports/']
    : ['playwright-report/', 'test-results/', 'allure-results/'];
  const files: GeneratedFile[] = [];

  if (ciSystem === 'github-actions' || ciSystem === 'GitHub Actions') {
    files.push({
      path: '.github/workflows/qa-tests.yml',
      content: `name: QA Tests\n\non:\n${ghTriggers(opts)}\njobs:\n  test:\n    runs-on: ubuntu-latest\n${envLine}${matrixYaml}    steps:\n      - uses: actions/checkout@v4\n${STACK_GH[stack].setup}\n      - run: ${testCmd}\n      - uses: actions/upload-artifact@v4\n        if: always()\n        with:\n          if-no-files-found: ignore\n          name: qa-report-${name}\n          path: |\n${artifactPaths.map((p) => `            ${p}\n`).join('')}${slackStep(name, opts.slackWebhook ?? '', 'github')}`
    });
  } else if (ciSystem === 'gitlab-ci' || ciSystem === 'GitLab CI') {
    const rules = [
      opts.onPush !== false ? '  - if: $CI_PIPELINE_SOURCE == "push"' : '',
      opts.onPr !== false ? '  - if: $CI_PIPELINE_SOURCE == "merge_request_event"' : '',
      opts.schedule ? `  - if: $CI_PIPELINE_SOURCE == "schedule"\n    variables:\n      SCHEDULE: "${opts.schedule}"` : '',
      opts.manual !== false ? '  - if: $CI_PIPELINE_SOURCE == "web"\n    when: manual' : ''
    ].filter(Boolean).join('\n');
    const notify = opts.slackWebhook
      ? `  after_script:\n    - |\n      if [ "$CI_JOB_STATUS" = "failed" ]; then\n        curl -sf -X POST -H 'Content-type: application/json' --data "{\\"text\\":\\"❌ ${name} failed on $CI_PROJECT_PATH ($CI_COMMIT_REF_NAME) — $CI_JOB_URL\\"}" "${opts.slackWebhook}" || true\n      fi\n`
      : '';
    files.push({
      path: '.gitlab-ci.yml',
      content: `stages: [test]\n\nqa-tests:\n  stage: test\n  image: ${STACK_GL_IMAGE[stack]}\n  rules:\n${rules || '    - when: on_success'}\n  script:\n${STACK_GL_SCRIPT[stack]}\n  artifacts:\n    when: always\n    paths: [${artifactPaths.join(', ')}]\n    reports:\n      junit: reports/junit.xml\n${notify}`
    });
  } else {
    const notifyBlock = opts.slackWebhook
      ? `        slackSend(channel: '#qa-alerts', color: 'danger', message: "❌ ${name} failed on ${opts.environment ?? 'default'} — ${opts.slackWebhook ? 'check Jenkins console' : ''}")`
      : opts.email
        ? `        emailext body: 'QA tests failed on ${name} (${opts.environment ?? 'default'}) — ${opts.email}', subject: 'QA failure: ${name}', to: '${opts.email}'`
        : '';
    files.push({
      path: 'Jenkinsfile',
      content: `pipeline {\n  agent any\n${opts.environment ? `  environment {\n    name '${opts.environment}'\n  }\n` : ''}  stages {\n    stage('Test') {\n      steps {\n${STACK_JENKINS[stack]}\n      }\n    }\n  }\n  post {\n    failure {\n${notifyBlock ? `      ${notifyBlock}\n` : ''}    }\n    always { archiveArtifacts artifacts: '${artifactPaths.join(',')}'${['node-playwright', 'python-pytest'].includes(stack) ? "\n      junit 'reports/junit.xml'" : ''} }\n  }\n}\n`
    });
  }
  project.ci = files;
  return files;
}
