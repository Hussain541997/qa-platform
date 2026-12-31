import { complete } from './llm.js';
import type { Project } from './store.js';
import type { RepoAnalysis } from './repo.js';
import type { RecommendationInput } from './recommend.js';
import type { GeneratedFile } from './store.js';

function requirePrd(project: Project): string {
  if (!project.prd) throw new Error('Upload a PRD first');
  return project.prd.text;
}

function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.search(/[[{]/);
  const end = Math.max(candidate.lastIndexOf(']'), candidate.lastIndexOf('}'));
  return JSON.parse(candidate.slice(start, end + 1));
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

const prdExcerpt = (p: Project) => requirePrd(p).slice(0, 12_000);

/** Short codebase context injected into generation prompts when a repo was analyzed. */
function repoContext(project: Project): string {
  const repo = project.repo as RepoAnalysis | undefined;
  if (!repo || repo.error) return '';
  const parts: string[] = [];
  if (repo.detectedFrameworks?.length) parts.push(`frameworks: ${repo.detectedFrameworks.join(', ')}`);
  if (repo.signals?.ciSystems?.length) parts.push(`CI: ${repo.signals.ciSystems.join(', ')}`);
  if (repo.signals?.keyFiles?.length) parts.push(`key files: ${repo.signals.keyFiles.slice(0, 15).join(', ')}`);
  if (repo.signals?.languages?.length) parts.push(`languages: ${repo.signals.languages.join(', ')}`);
  if (!parts.length) return '';
  return `\nCODEBASE CONTEXT (analyzed repository — align terminology, flows and technical details with it):\n${parts.join('\n')}\n`;
}

/* ---------------------------------- stories ---------------------------------- */

export async function generateStories(project: Project): Promise<unknown> {
  const prompt = `You are a senior QA analyst. From the PRD below, extract user stories.

Rules:
- Format each story as: "As a <role>, I want <capability>, so that <benefit>".
- Include an "acceptanceCriteria" array of 3-6 testable Given/When/Then-style criteria per story.
- Include "priority" (P0/P1/P2) and a short "rationale".
- Cover functional, validation/error, boundary and non-functional concerns where the PRD implies them.
- Return ONLY a JSON array: [{ "id": "US-001", "title": "...", "story": "...", "acceptanceCriteria": [...], "priority": "P0", "rationale": "..." }]
${repoContext(project)}
PRD:
"""
${prdExcerpt(project)}
"""`;

  const mock = () => JSON.stringify([
    {
      id: 'US-001',
      title: 'Core happy path',
      story: `As a user, I want to ${project.appName ?? 'use the application'} so that I can accomplish the primary goal described in the PRD.`,
      acceptanceCriteria: [
        'User can access the primary feature from the main entry point',
        'Feature completes successfully with valid input',
        'Success feedback is displayed to the user'
      ],
      priority: 'P0',
      rationale: 'Mock output — set ANTHROPIC_API_KEY for real generation.'
    }
  ]);

  project.stories = await askJson(project, prompt, mock);
  return project.stories;
}

/* ------------------------------- scenarios/cases ------------------------------ */

export async function generateTestCases(project: Project): Promise<unknown> {
  const stories = JSON.stringify(project.stories ?? []).slice(0, 20_000);
  const prompt = `You are a QA test designer. Given these user stories, produce test scenarios and detailed test cases.

Apply these techniques systematically per story:
- Happy path
- Negative / validation errors
- Boundary values
- State transitions where relevant

Return ONLY JSON:
{
  "scenarios": [{ "id": "SC-001", "storyId": "US-001", "title": "...", "description": "...", "technique": "happy-path|negative|boundary|state-transition" }],
  "testCases": [{ "id": "TC-001", "scenarioId": "SC-001", "storyId": "US-001", "title": "...", "preconditions": [...], "steps": ["1. ...", "2. ..."], "expectedResults": [...], "priority": "P0|P1|P2", "type": "functional|negative|boundary|regression" }]
}
Aim for 3-8 test cases per story. Make steps concrete and automatable.
${repoContext(project)}
USER STORIES:
${stories}`;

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

  project.testCases = await askJson(project, prompt, mock);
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

export async function generateScripts(project: Project, framework: string, repo?: RepoAnalysis): Promise<GeneratedFile[]> {
  const guidance = FRAMEWORK_GUIDANCE[framework] ?? FRAMEWORK_GUIDANCE['Playwright'];
  const repoCtx = repo && !repo.error
    ? `Repository signals: detected frameworks [${repo.detectedFrameworks.join(', ')}], CI: [${repo.signals.ciSystems.join(', ')}], key files: [${repo.signals.keyFiles.join(', ')}]. Match the repo's existing conventions.` +
      (repo.snippets?.length
        ? `\n\nEXISTING TEST/PAGE CODE (reuse their locator strategies, fixtures and naming):\n` +
          repo.snippets.map((s) => `--- ${s.path} ---\n${s.content.slice(0, 3000)}`).join('\n\n')
        : '')
    : '';

  const allCases = (project.testCases as { testCases?: unknown[] })?.testCases ?? [];
  // Chunk cases so each LLM call produces a small, parseable set of files —
  // large suites otherwise truncate the JSON response.
  const CHUNK = 15;
  const chunks: unknown[][] = [];
  for (let i = 0; i < Math.max(allCases.length, 1); i += CHUNK) {
    chunks.push(allCases.slice(i, i + CHUNK));
  }

  // Run chunk generations in parallel — sequential calls can exceed HTTP timeouts.
  const results = await Promise.allSettled(
    chunks.map(async (chunk) => {
      const cases = JSON.stringify({ testCases: chunk }).slice(0, 20_000);
      const prompt = `You are a staff SDET generating production-quality automated tests.

FRAMEWORK: ${framework}
${guidance}
${repoCtx}

TEST CASES (JSON subset — generate specs covering ONLY these cases):
${cases}

Output ONLY a JSON array of files: [{ "path": "relative/path.ext", "content": "...file contents..." }]
Include: spec files, page objects/components, fixtures/helpers as appropriate. Keep code complete and runnable — no placeholders like TODO or "...".
CRITICAL: every spec file must import { test, expect } from '@playwright/test' and use ONLY built-in fixtures (page, context, request) — do NOT define custom fixtures or require fixture parameters that aren't built-in. If you emit page objects, specs must import them with correct relative paths.`;

      const mock = () => JSON.stringify([
        {
          path: `tests/generated/${(project.appName ?? 'app').toLowerCase().replace(/\s+/g, '-')}.spec.ts`,
          content: `import { test, expect } from '@playwright/test';\n\n// Generated by QA Platform — review before merging.\n\ntest.describe('Generated suite', () => {\n  test('placeholder', async ({ page }) => {\n    await page.goto('/');\n    await expect(page).toHaveTitle(/.+/);\n  });\n});\n`
        }
      ]);

      return askJson(project, prompt, mock);
    })
  );

  const files: GeneratedFile[] = [];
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
        // Shared helpers/page objects: keep the first (richest) version only.
        continue;
      } else {
        files.push(f);
      }
    }
  }

  project.scripts = files;
  return files;
}

/* ----------------------------------- CI -------------------------------------- */

export function generateCi(project: Project, ciSystem: string, framework: string): GeneratedFile[] {
  const name = project.appName ?? 'app';
  const tag = framework === 'REST Assured' || framework === 'Selenium' ? 'mvn test' : 'npx playwright test';

  const files: GeneratedFile[] = [];
  if (ciSystem === 'github-actions' || ciSystem === 'GitHub Actions') {
    files.push({
      path: '.github/workflows/qa-tests.yml',
      content: `name: QA Tests\n\non: [push, pull_request]\n\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 20\n          cache: npm\n      - run: npm ci\n      - run: npx playwright install --with-deps chromium\n      - run: ${tag}\n      - uses: actions/upload-artifact@v4\n        if: always()\n        with:\n          name: qa-report-${name}\n          path: playwright-report/\n`
    });
  } else if (ciSystem === 'gitlab-ci' || ciSystem === 'GitLab CI') {
    files.push({
      path: '.gitlab-ci.yml',
      content: `stages: [test]\n\nqa-tests:\n  stage: test\n  image: mcr.microsoft.com/playwright:v1.49.0-jammy\n  script:\n    - npm ci\n    - npx playwright test\n  artifacts:\n    when: always\n    paths: [playwright-report/]\n`
    });
  } else {
    files.push({
      path: 'Jenkinsfile',
      content: `pipeline {\n  agent any\n  stages {\n    stage('Test') {\n      steps {\n        sh 'npm ci'\n        sh 'npx playwright install --with-deps chromium'\n        sh '${tag}'\n      }\n    }\n  }\n  post { always { archiveArtifacts artifacts: 'playwright-report/**' } }\n}\n`
    });
  }
  project.ci = files;
  return files;
}
