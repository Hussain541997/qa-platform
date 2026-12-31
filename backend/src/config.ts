import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const defaultExecRepoPath = path.resolve(here, '../../executor');

export const config = {
  port: Number(process.env.PORT ?? 4000),
  anthropicApiKey: process.env.ANTHROPIC_API_KEY,
  /** LLM provider: 'anthropic' | 'openai' */
  llmProvider: (process.env.LLM_PROVIDER ?? 'anthropic') as 'anthropic' | 'openai' | 'custom' | 'gemini',
  openaiApiKey: process.env.OPENAI_API_KEY,
  openaiModel: process.env.OPENAI_MODEL ?? 'gpt-4o-mini',
  /** Generic OpenAI-compatible provider (Groq, DeepSeek, Mistral, Ollama…). */
  customBaseUrl: process.env.CUSTOM_LLM_BASE_URL,
  customApiKey: process.env.CUSTOM_LLM_API_KEY,
  customModel: process.env.CUSTOM_LLM_MODEL ?? 'llama-3.3-70b-versatile',
  /** Google Gemini via Interactions API (AI Studio key). */
  geminiApiKey: process.env.GEMINI_API_KEY,
  geminiModel: process.env.GEMINI_MODEL ?? 'gemini-helium',
  anthropicModel: process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-5-20250929',
  /** Max characters of PRD text sent to the model. */
  prdMaxChars: Number(process.env.PRD_MAX_CHARS ?? 60_000),
  /** Optional GitHub token for private repo analysis and PR creation. */
  githubToken: process.env.GITHUB_TOKEN,
  /** Optional GitLab token for private project analysis. */
  gitlabToken: process.env.GITLAB_TOKEN,
  /** Optional API token — when set, all /api routes require `Authorization: Bearer <token>`. */
  apiToken: process.env.API_TOKEN,
  /** Jira/Confluence credentials for authenticated PRD page fetches (email + API token). */
  jiraEmail: process.env.JIRA_EMAIL,
  jiraApiToken: process.env.JIRA_API_TOKEN,
  confluenceEmail: process.env.CONFLUENCE_EMAIL,
  confluenceApiToken: process.env.CONFLUENCE_API_TOKEN,
  /**
   * Path to the Playwright runner used to execute generated specs.
   * Defaults to the bundled executor/ workspace inside this repo;
   * override with EXECUTION_REPO_PATH to use an external framework repo.
   */
  execRepoPath: process.env.EXECUTION_REPO_PATH
    ? path.resolve(process.env.EXECUTION_REPO_PATH)
    : defaultExecRepoPath,
  /** Max time for a generated-suite execution run. */
  execTimeoutMs: Number(process.env.EXEC_TIMEOUT_MS ?? 10 * 60_000)
};

export const llmEnabled = Boolean(
  config.anthropicApiKey || config.openaiApiKey || config.customApiKey || config.geminiApiKey
);
