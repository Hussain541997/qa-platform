import type { RepoAnalysis } from './repo.js';

const GITLAB_API = 'https://gitlab.com/api/v4';

interface GlContentItem {
  name: string;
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
    `${GITLAB_API}/projects/${encoded}/repository/tree?ref=${encodeURIComponent(branch)}&per_page=100`,
    token
  );
  if (!tree) return fail('Could not list repository tree');

  const names = new Set(tree.map((i) => i.name));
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
    // GitHub workflows inside a GitLab repo are uncommon; check anyway via tree path prefix.
    signals.ciSystems.push('possible-github-actions');
  }

  const [owner, ...rest] = projectPath.split('/');
  return {
    repoUrl, owner, repo: rest.join('/'), defaultBranch: branch,
    signals, detectedFrameworks: [...detected]
  };
}
