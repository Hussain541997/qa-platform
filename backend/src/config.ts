import 'dotenv/config';
import path from 'node:path';

export const config = {
  port: Number(process.env.PORT ?? 4000),
  anthropicApiKey: process.env.ANTHROPIC_API_KEY,
  anthropicModel: process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-5-20250929',
  /** Max characters of PRD text sent to the model. */
  prdMaxChars: Number(process.env.PRD_MAX_CHARS ?? 60_000),
  /** Optional GitHub token for private repo analysis and PR creation. */
  githubToken: process.env.GITHUB_TOKEN,
  /** Optional GitLab token for private project analysis. */
  gitlabToken: process.env.GITLAB_TOKEN,
  /**
   * Path to the Playwright framework repo used to execute generated specs.
   * Defaults to the sibling sdet-playwright-enterprise checkout.
   */
  execRepoPath: process.env.EXECUTION_REPO_PATH
    ? path.resolve(process.env.EXECUTION_REPO_PATH)
    : path.resolve(process.cwd(), '../../sdet-playwright-enterprise'),
  /** Max time for a generated-suite execution run. */
  execTimeoutMs: Number(process.env.EXEC_TIMEOUT_MS ?? 10 * 60_000)
};

export const llmEnabled = Boolean(config.anthropicApiKey);
