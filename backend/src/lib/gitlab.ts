import type { RepoAnalysis } from './repo.js';

const GITLAB_API = 'https://gitlab.com/api/v4';

interface GlContentItem {
  name: string;
  path: string;
  type: 'blob' | 'tree';
}

function parseGitlabUrl(repoUrl: string): string | null {
  const m = repoUrl.match(/gitlab\.com[/:]([\w./-]+?)(?:\.git)?\/?$/i);
  return m ? m[1].replace(/\/+$/, '') : null;
}

async function glJson<T>(url: string, token?: string): Promise<T | null> {
  const res = await fetch(url, {
    headers: token ? { 'PRIVATE-TOKEN': token } : {}
  });
  if (!res.ok) return null;
  return (await res.json()) as T;
}

async function glText(url: string, token?: string): Promise<string | null> {
  const res = await fetch(url, { headers: token ? { 'PRIVATE-TOKEN': token } : {} });
  if (!res.ok) return null;
  return res.text();
}

/**
 * Analyzes a GitLab.com project using the Repository Tree + Files API.
 * Returns the same RepoAnalysis shape as the GitHub analyzer.
 */
export async function analyzeGitlabRepo(repoUrl: string, token?: string): Promise<RepoAnalysis> {
  const projectPath = parseGitlabUrl(repoUrl);
  const fail = (error: string): RepoAnalysis => ({
    repoUrl, owner: '', repo: projectPath ?? '', defaultBranch: '',
    signals: { languages: [], hasPlaywright: false, hasCypress: false, hasSelenium: false, hasRestAssured: false, hasPytest: false, ciSystems: [], keyFiles: [] },
    detectedFrameworks: [], error
  });
  if (!projectPath) return fail('Only gitlab.com URLs are supported');

  const encoded = encodeURIComponent(projectPath);
  const project = await glJson<{ default_branch?: string }>(`${GITLAB_API}/projects/${encoded}`, token);
  if (!project) return fail('GitLab API error: project not found or private (set GITLAB_TOKEN)');
  const branch = project.default_branch ?? 'main';

  const tree = await glJson<GlContentItem[]>(
    `${GITLAB_API}/projects/${encoded}/repository/tree?ref=${encodeURIComponent(branch)}&per_page=100&recursive=true`,
    token
  );
  if (!tree) return fail('Could not list repository tree');

  const paths = tree.filter((i) => i.type === 'blob').map((i) => i.path).filter(Boolean);
  const names = new Set(paths.map((p) => p.split('/').pop() ?? p));
  const signals: RepoAnalysis['signals'] = {
    languages: [], hasPlaywright: false, hasCypress: false, hasSelenium: false,
    hasRestAssured: false, hasPytest: false, ciSystems: [], keyFiles: []
  };
  const detected = new Set<string>();

  const file = (p: string) =>
    glText(`${GITLAB_API}/projects/${encoded}/repository/files/${encodeURIComponent(p)}/raw?ref=${encodeURIComponent(branch)}`, token);

  if (names.has('package.json')) {
    const pkgText = await file('package.json');
    if (pkgText) {
      try {
        const pkg = JSON.parse(pkgText) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
        const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
        if (deps['@playwright/test'] || deps['playwright']) { signals.hasPlaywright = true; detected.add('Playwright'); signals.keyFiles.push('package.json (@playwright/test)'); }
        if (deps['cypress']) { signals.hasCypress = true; detected.add('Cypress'); signals.keyFiles.push('package.json (cypress)'); }
        signals.languages.push('node');
      } catch { /* ignore */ }
    }
  }

  const markers: Array<[string, () => void]> = [
    ['playwright.config.ts', () => { signals.hasPlaywright = true; detected.add('Playwright'); signals.keyFiles.push('playwright.config.ts'); }],
    ['playwright.config.js', () => { signals.hasPlaywright = true; detected.add('Playwright'); signals.keyFiles.push('playwright.config.js'); }],
    ['cypress.config.ts', () => { signals.hasCypress = true; detected.add('Cypress'); signals.keyFiles.push('cypress.config.ts'); }],
    ['cypress.json', () => { signals.hasCypress = true; detected.add('Cypress'); signals.keyFiles.push('cypress.json'); }],
    ['pytest.ini', () => { signals.hasPytest = true; detected.add('pytest'); signals.keyFiles.push('pytest.ini'); }],
    ['pyproject.toml', () => { signals.hasPytest = true; detected.add('pytest'); signals.keyFiles.push('pyproject.toml'); }],
    ['pom.xml', () => { signals.languages.push('java'); signals.keyFiles.push('pom.xml'); }],
    ['build.gradle', () => { signals.languages.push('java'); signals.keyFiles.push('build.gradle'); }],
    ['build.gradle.kts', () => { signals.languages.push('java'); signals.keyFiles.push('build.gradle.kts'); }],
    ['.gitlab-ci.yml', () => { signals.ciSystems.push('gitlab-ci'); detected.add('GitLab CI'); signals.keyFiles.push('.gitlab-ci.yml'); }],
    ['Jenkinsfile', () => { signals.ciSystems.push('jenkins'); detected.add('Jenkins'); signals.keyFiles.push('Jenkinsfile'); }]
  ];
  for (const [f, apply] of markers) if (names.has(f)) apply();

  for (const buildFile of ['pom.xml', 'build.gradle', 'build.gradle.kts']) {
    if (!names.has(buildFile)) continue;
    const content = await file(buildFile);
    if (!content) continue;
    if (/selenium/i.test(content)) { signals.hasSelenium = true; detected.add('Selenium'); }
    if (/rest-?assured/i.test(content)) { signals.hasRestAssured = true; detected.add('REST Assured'); }
  }

  if (names.has('.github')) {
    signals.ciSystems.push('possible-github-actions');
  }

  // Framework detection + snippets from full tree paths (parity with GitHub analyzer).
  if (paths.some((p) => /(^|\/)playwright\.config\.[jt]s$/.test(p))) { signals.hasPlaywright = true; detected.add('Playwright'); }
  if (paths.some((p) => /(^|\/)cypress\.config\.[jt]s$|(^|\/)cypress\.json$/.test(p) || p.startsWith('cypress/'))) { signals.hasCypress = true; detected.add('Cypress'); }
  if (paths.some((p) => /(^|\/)pytest\.ini$|(^|\/)conftest\.py$/.test(p))) { signals.hasPytest = true; detected.add('pytest'); }

  const snippets = await collectGlSnippets(encoded, branch, paths, file, token);

  const [owner, ...rest] = projectPath.split('/');
  return {
    repoUrl, owner, repo: rest.join('/'), defaultBranch: branch,
    signals, detectedFrameworks: [...detected], snippets
  };
}

const SNIPPET_FILE_RE = /\.(spec|test)\.[jt]sx?$|\.page\.[jt]sx?$|\.(page|po)\.py$|_test\.py$/i;
const MAX_SNIPPETS = 8;
const SNIPPET_CHARS = 4000;

function snippetScore(path: string): number {
  let score = 0;
  if (/(^|\/)(tests?|e2e|cypress|spec)(\/|$)/i.test(path)) score += 3;
  if (/page|fixture|pom/i.test(path)) score += 2;
  if (/\.(spec|test)\./i.test(path)) score += 2;
  return score;
}

async function collectGlSnippets(
  encoded: string,
  branch: string,
  paths: string[],
  file: (p: string) => Promise<string | null>,
  token?: string
): Promise<RepoAnalysis['snippets']> {
  const candidates = paths
    .filter((p) => SNIPPET_FILE_RE.test(p) && !p.includes('node_modules'))
    .sort((a, b) => snippetScore(b) - snippetScore(a))
    .slice(0, MAX_SNIPPETS);
  const out: NonNullable<RepoAnalysis['snippets']> = [];
  for (const p of candidates) {
    const content = await file(p);
    if (content) out.push({ path: p, content: content.slice(0, SNIPPET_CHARS) });
  }
  return out.length ? out : undefined;
}
