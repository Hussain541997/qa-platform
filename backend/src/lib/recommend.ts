import type { RepoAnalysis } from './repo.js';

export interface FrameworkRecommendation {
  framework: string;
  score: number;
  reasons: string[];
}

export interface RecommendationInput {
  appType?: 'web' | 'api' | 'mobile' | 'fullstack';
  teamLanguage?: 'typescript' | 'javascript' | 'java' | 'python' | 'csharp' | 'other';
  repo?: RepoAnalysis;
}

const FRAMEWORKS = ['Playwright', 'Cypress', 'Selenium', 'REST Assured', 'pytest', 'Appium'] as const;

/**
 * Rule-based recommender. Repo signals dominate; questionnaire answers break
 * ties and cover the no-repo case. Scores are explainable — every point has a reason.
 */
export function recommendFrameworks(input: RecommendationInput): FrameworkRecommendation[] {
  const scores = new Map<string, { score: number; reasons: string[] }>();
  const add = (f: string, pts: number, reason: string) => {
    const cur = scores.get(f) ?? { score: 0, reasons: [] };
    cur.score += pts;
    cur.reasons.push(reason);
    scores.set(f, cur);
  };

  const repo = input.repo;
  if (repo && !repo.error) {
    if (repo.signals.hasPlaywright) add('Playwright', 50, 'playwright config/dependency detected in repo');
    if (repo.signals.hasCypress) add('Cypress', 50, 'cypress config/dependency detected in repo');
    if (repo.signals.hasSelenium) add('Selenium', 40, 'Selenium dependency detected in build files');
    if (repo.signals.hasRestAssured) add('REST Assured', 40, 'REST Assured dependency detected in build files');
    if (repo.signals.hasPytest) add('pytest', 40, 'pytest config detected in repo');
    if (repo.packageJson) {
      add('Playwright', 10, 'Node/TypeScript project detected');
      add('Cypress', 8, 'Node/TypeScript project detected');
    }
    if (repo.signals.languages.includes('java')) {
      add('Selenium', 10, 'Java project detected');
      add('REST Assured', 10, 'Java project detected');
    }
  }

  const appType = input.appType ?? 'web';
  // Infer team language from analyzed repo signals when not explicitly provided.
  const repoLang = input.repo?.signals?.languages ?? [];
  const inferred =
    repoLang.includes('typescript') || repoLang.includes('javascript') ? 'typescript'
    : repoLang.includes('java') || repoLang.includes('kotlin') ? 'java'
    : repoLang.includes('python') ? 'python'
    : repoLang.includes('csharp') ? 'csharp'
    : undefined;
  const lang = input.teamLanguage ?? inferred ?? 'typescript';

  if (appType === 'web' || appType === 'fullstack') {
    if (lang === 'typescript' || lang === 'javascript') {
      add('Playwright', 15, `${lang} team — Playwright has first-class TS support`);
      add('Cypress', 12, `${lang} team — Cypress has strong JS ecosystem`);
    } else if (lang === 'java') {
      add('Selenium', 15, 'Java team — Selenium is the standard');
      add('Playwright', 8, 'Playwright has a Java port');
    } else if (lang === 'python') {
      add('pytest', 12, 'Python team');
      add('Selenium', 10, 'Python bindings available');
    }
    if (appType === 'fullstack') add('REST Assured', 8, 'fullstack app likely exposes APIs to test');
  }
  if (appType === 'api') {
    if (lang === 'java') add('REST Assured', 20, 'Java API testing standard');
    if (lang === 'typescript' || lang === 'javascript') add('Playwright', 10, 'APIRequestContext covers REST');
    add('pytest', 10, 'pytest + httpx/request is common for APIs');
  }
  if (appType === 'mobile') {
    add('Appium', 25, 'mobile apps require Appium or vendor clouds');
  }

  // Ensure every known framework appears, ranked.
  return FRAMEWORKS.map((framework) => {
    const entry = scores.get(framework) ?? { score: 0, reasons: [] };
    return { framework, score: entry.score, reasons: entry.reasons };
  }).sort((a, b) => b.score - a.score);
}
