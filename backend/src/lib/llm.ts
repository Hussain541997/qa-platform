import Anthropic from '@anthropic-ai/sdk';
import { config, llmEnabled } from '../config.js';

let client: Anthropic | null = null;

function getClient(): Anthropic | null {
  if (!config.anthropicApiKey) return null;
  if (!client) client = new Anthropic({ apiKey: config.anthropicApiKey, timeout: 120_000, maxRetries: 2 });
  return client;
}

export function resetClient(): void {
  client = null;
}

export interface LlmResult {
  text: string;
  /** true when the mock fallback produced the output (no API key). */
  mocked: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function isRetryable(error: unknown): boolean {
  const status = (error as { status?: number }).status;
  if (status === 429 || (status !== undefined && status >= 500)) return true;
  const msg = error instanceof Error ? error.message : String(error);
  return /timeout|ECONNRESET|ETIMEDOUT|fetch failed|overloaded/i.test(msg);
}

/**
 * Single entry point for all generation. Uses Claude when ANTHROPIC_API_KEY is
 * configured; otherwise returns deterministic mock output so the platform is
 * demoable end-to-end without a key. Retries transient API failures twice.
 */
export async function complete(prompt: string, mockFn: () => string): Promise<LlmResult> {
  const llm = getClient();
  if (!llm) return { text: mockFn(), mocked: true };

  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const message = await llm.messages.create({
        model: config.anthropicModel,
        max_tokens: 8192,
        messages: [{ role: 'user', content: prompt }]
      });
      const text = message.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      return { text, mocked: false };
    } catch (error) {
      lastError = error;
      if (!isRetryable(error) || attempt === 2) break;
      await sleep(1000 * (attempt + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
