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

  const file = async (p: string) => apiText(`${API}/repos/${owner}/${repo}/contents/${p}?ref=${branch}`);

  // package.json → JS/TS framework deps
  if (names.has('package.json')) {
    const pkgText = await file('package.json');
    if (pkgText) {
      try {
        const pkg = JSON.parse(pkgText) as RepoAnalysis['packageJson'];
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

  return { repoUrl, owner, repo, defaultBranch: branch, signals, detectedFrameworks: [...detected] };
}
