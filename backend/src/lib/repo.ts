import { config } from '../config.js';

const API = 'https://api.github.com';
const UA = {
  'User-Agent': 'qa-platform',
  Accept: 'application/vnd.github+json',
  ...(config.githubToken ? { Authorization: `Bearer ${config.githubToken}` } : {})
};

export interface RepoAnalysis {
  repoUrl: string;
  owner: string;
  repo: string;
  defaultBranch: string;
  signals: {
    languages: string[];
    hasPlaywright: boolean;
    hasCypress: boolean;
    hasSelenium: boolean;
    hasRestAssured: boolean;
    hasPytest: boolean;
    ciSystems: string[];
    keyFiles: string[];
  };
  detectedFrameworks: string[];
  packageJson?: { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  /** Relevant source snippets (existing tests, page objects) for generation context. */
  snippets?: Array<{ path: string; content: string }>;
  error?: string;
}

interface ContentItem {
  name: string;
  type: 'file' | 'dir' | 'symlink' | 'submodule';
  path: string;
}

function parseGithubUrl(repoUrl: string): { owner: string; repo: string } | null {
  const m = repoUrl.match(/github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i);
  return m ? { owner: m[1], repo: m[2] } : null;
}

function failure(repoUrl: string, owner = '', repo = '', error = ''): RepoAnalysis {
  return { repoUrl, owner, repo, defaultBranch: '', signals: emptySignals(), detectedFrameworks: [], error };
}

function emptySignals(): RepoAnalysis['signals'] {
  return { languages: [], hasPlaywright: false, hasCypress: false, hasSelenium: false, hasRestAssured: false, hasPytest: false, ciSystems: [], keyFiles: [] };
}

async function apiJson<T>(url: string): Promise<T | null> {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) return null;
  return (await res.json()) as T;
}

async function apiText(url: string): Promise<string | null> {
  const res = await fetch(url, { headers: { ...UA, Accept: 'application/vnd.github.raw' } });
  if (!res.ok) return null;
  return res.text();
}

/**
 * Analyzes a public GitHub repo using only the Contents API — fetches root
 * listing plus a small set of marker files instead of downloading the whole
 * tarball. Private repos are not supported in MVP.
 */
export async function analyzeRepo(repoUrl: string): Promise<RepoAnalysis> {
  const parsed = parseGithubUrl(repoUrl);
  if (!parsed) return failure(repoUrl, '', '', 'Only public github.com URLs are supported');
  const { owner, repo } = parsed;

  const meta = await apiJson<{ default_branch?: string }>(`${API}/repos/${owner}/${repo}`);
  if (!meta) return failure(repoUrl, owner, repo, 'GitHub API error: repo not found or private');
  const branch = meta.default_branch ?? 'main';

  const root = await apiJson<ContentItem[]>(`${API}/repos/${owner}/${repo}/contents?ref=${branch}`);
  if (!root) return failure(repoUrl, owner, repo, 'Could not list repository root');

  const names = new Set(root.map((i) => i.name));
  const signals = emptySignals();
  const detected = new Set<string>();
  let pkgJson: RepoAnalysis['packageJson'];

  const file = async (p: string) => apiText(`${API}/repos/${owner}/${repo}/contents/${p}?ref=${branch}`);

  // package.json → JS/TS framework deps
  if (names.has('package.json')) {
    const pkgText = await file('package.json');
    if (pkgText) {
      try {
        const pkg = JSON.parse(pkgText) as RepoAnalysis['packageJson'];
        pkgJson = pkg;
        const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
        if (deps['@playwright/test'] || deps['playwright']) { signals.hasPlaywright = true; detected.add('Playwright'); signals.keyFiles.push('package.json (@playwright/test)'); }
        if (deps['cypress']) { signals.hasCypress = true; detected.add('Cypress'); signals.keyFiles.push('package.json (cypress)'); }
        signals.languages.push('node');
      } catch { /* ignore */ }
    }
  }

  // Root marker files
  const markers: Array<[string, () => void]> = [
    ['playwright.config.ts', () => { signals.hasPlaywright = true; detected.add('Playwright'); signals.keyFiles.push('playwright.config.ts'); }],
    ['playwright.config.js', () => { signals.hasPlaywright = true; detected.add('Playwright'); signals.keyFiles.push('playwright.config.js'); }],
    ['cypress.config.ts', () => { signals.hasCypress = true; detected.add('Cypress'); signals.keyFiles.push('cypress.config.ts'); }],
    ['cypress.config.js', () => { signals.hasCypress = true; detected.add('Cypress'); signals.keyFiles.push('cypress.config.js'); }],
    ['cypress.json', () => { signals.hasCypress = true; detected.add('Cypress'); signals.keyFiles.push('cypress.json'); }],
    ['pytest.ini', () => { signals.hasPytest = true; detected.add('pytest'); signals.keyFiles.push('pytest.ini'); }],
    ['pyproject.toml', () => { signals.hasPytest = true; detected.add('pytest'); signals.keyFiles.push('pyproject.toml'); }],
    ['pom.xml', () => { signals.languages.push('java'); signals.keyFiles.push('pom.xml'); }],
    ['build.gradle', () => { signals.languages.push('java'); signals.keyFiles.push('build.gradle'); }],
    ['build.gradle.kts', () => { signals.languages.push('java'); signals.keyFiles.push('build.gradle.kts'); }],
    ['.gitlab-ci.yml', () => { signals.ciSystems.push('gitlab-ci'); detected.add('GitLab CI'); }],
    ['Jenkinsfile', () => { signals.ciSystems.push('jenkins'); detected.add('Jenkins'); }]
  ];
  for (const [file, apply] of markers) {
    if (names.has(file)) apply();
  }

  // Java build files → Selenium / REST Assured content scan
  for (const buildFile of ['pom.xml', 'build.gradle', 'build.gradle.kts']) {
    if (!names.has(buildFile)) continue;
    const content = await file(buildFile);
    if (!content) continue;
    if (/selenium/i.test(content)) { signals.hasSelenium = true; detected.add('Selenium'); }
    if (/rest-?assured/i.test(content)) { signals.hasRestAssured = true; detected.add('REST Assured'); }
  }
  if (signals.hasPlaywright) detected.add('Playwright');
  if (signals.hasCypress) detected.add('Cypress');
  if (signals.hasSelenium) detected.add('Selenium');
  if (signals.hasRestAssured) detected.add('REST Assured');
  if (signals.hasPytest) detected.add('pytest');

  // CI: GitHub workflows directory
  if (names.has('.github')) {
    const workflows = await apiJson<ContentItem[]>(`${API}/repos/${owner}/${repo}/contents/.github/workflows?ref=${branch}`);
    if (workflows) {
      for (const w of workflows) {
        signals.ciSystems.push(`github-actions:${w.name}`);
        detected.add('GitHub Actions');
      }
    }
  }

  // Full recursive tree — one API call gives every path in the repo.
  const treePaths = await fetchTreePaths(owner, repo, branch);

  // Infer languages from file extensions across the whole tree (polyglot repos).
  if (treePaths) {
    const EXT_LANG: Record<string, string> = {
      ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
      js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
      py: 'python', java: 'java', kt: 'kotlin', kts: 'kotlin', scala: 'scala',
      go: 'go', rb: 'ruby', cs: 'csharp', php: 'php', rs: 'rust',
      swift: 'swift', dart: 'dart', ex: 'elixir', exs: 'elixir', hs: 'haskell',
      lua: 'lua', pl: 'perl', r: 'r', m: 'objective-c', mm: 'objective-c'
    };
    const counts = new Map<string, number>();
    for (const p of treePaths) {
      const ext = p.split('.').pop()?.toLowerCase() ?? '';
      const lang = EXT_LANG[ext];
      if (lang) counts.set(lang, (counts.get(lang) ?? 0) + 1);
    }
    const inferred = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([l]) => l);
    for (const l of inferred) if (!signals.languages.includes(l)) signals.languages.push(l);
    if (inferred.length) signals.keyFiles.push(`languages: ${inferred.join(', ')} (${treePaths.length} files)`);
  }

  // Framework detection from paths anywhere in the repo (catches nested configs).
  if (treePaths) {
    if (treePaths.some((p) => /(^|\/)playwright\.config\.[jt]s$/.test(p))) {
      signals.hasPlaywright = true; detected.add('Playwright');
    }
    if (treePaths.some((p) => /(^|\/)cypress\.config\.[jt]s$|(^|\/)cypress\.json$/.test(p) || p.startsWith('cypress/'))) {
      signals.hasCypress = true; detected.add('Cypress');
    }
    if (treePaths.some((p) => /(^|\/)pytest\.ini$|(^|\/)conftest\.py$/.test(p))) {
      signals.hasPytest = true; detected.add('pytest');
    }
  }

  // Deep context: fetch snippets of existing tests/page objects so generated
  // scripts reuse real locators, fixtures and conventions.
  const snippets = treePaths ? await collectSnippets(owner, repo, branch, treePaths) : undefined;

  return {
    repoUrl, owner, repo, defaultBranch: branch, signals,
    detectedFrameworks: [...detected],
    packageJson: pkgJson,
    snippets
  };
}

interface TreeResponse {
  tree?: Array<{ path: string; type: string }>;
  truncated?: boolean;
}

async function fetchTreePaths(owner: string, repo: string, branch: string): Promise<string[] | null> {
  const data = await apiJson<TreeResponse>(
    `${API}/repos/${owner}/${repo}/git/trees/${branch}?recursive=1`
  );
  if (!data?.tree) return null;
  return data.tree.filter((n) => n.type === 'blob').map((n) => n.path);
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

async function collectSnippets(
  owner: string,
  repo: string,
  branch: string,
  paths: string[]
): Promise<RepoAnalysis['snippets']> {
  const candidates = paths
    .filter((p) => SNIPPET_FILE_RE.test(p) && !p.includes('node_modules'))
    .sort((a, b) => snippetScore(b) - snippetScore(a))
    .slice(0, MAX_SNIPPETS);

  const out: NonNullable<RepoAnalysis['snippets']> = [];
  for (const p of candidates) {
    const content = await apiText(`${API}/repos/${owner}/${repo}/contents/${p}?ref=${branch}`);
    if (content) out.push({ path: p, content: content.slice(0, SNIPPET_CHARS) });
  }
  return out.length ? out : undefined;
}
