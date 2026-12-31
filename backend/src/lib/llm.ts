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

async function callGemini(prompt: string): Promise<string> {
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': config.geminiApiKey!
    },
    body: JSON.stringify({ model: config.geminiModel, input: prompt }),
    signal: AbortSignal.timeout(120_000)
  });
  if (!res.ok) throw Object.assign(new Error(`Gemini ${res.status}`), { status: res.status });
  const data = (await res.json()) as {
    output_text?: string;
    steps?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
  };
  // Interactions API returns model output inside steps[].
  const text =
    data.output_text ??
    (data.steps ?? [])
      .filter((s) => s.type === 'model_output')
      .flatMap((s) => s.content ?? [])
      .filter((c) => c.type === 'text' && c.text)
      .map((c) => c.text)
      .join('\n');
  if (!text) throw new Error('Gemini returned empty response');
  return text;
}

async function callOpenAICompatible(prompt: string, baseUrl: string, model: string, apiKey: string): Promise<string> {
  const res = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      max_tokens: 8192,
      messages: [{ role: 'user', content: prompt }]
    }),
    signal: AbortSignal.timeout(120_000)
  });
  if (!res.ok) throw Object.assign(new Error(`OpenAI ${res.status}`), { status: res.status });
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new Error('OpenAI returned empty response');
  return text;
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
  const provider = config.llmProvider === 'openai' ? 'openai' : config.llmProvider === 'custom' ? 'custom' : config.llmProvider === 'gemini' ? 'gemini' : 'anthropic';
  const key = provider === 'openai' ? config.openaiApiKey : provider === 'custom' ? config.customApiKey : provider === 'gemini' ? config.geminiApiKey : config.anthropicApiKey;
  if (!key) return { text: mockFn(), mocked: true };

  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const text = provider === 'openai'
        ? await callOpenAICompatible(prompt, 'https://api.openai.com/v1', config.openaiModel, config.openaiApiKey!)
        : provider === 'custom'
          ? await callOpenAICompatible(prompt, config.customBaseUrl ?? 'http://localhost:11434/v1', config.customModel ?? 'llama3.1', config.customApiKey ?? 'ollama')
          : provider === 'gemini'
            ? await callGemini(prompt)
            : await (async () => {
            const llm = getClient();
            if (!llm) throw new Error('no client');
            const message = await llm.messages.create({
              model: config.anthropicModel,
              max_tokens: 8192,
              messages: [{ role: 'user', content: prompt }]
            });
            return message.content
              .filter((b): b is Anthropic.TextBlock => b.type === 'text')
              .map((b) => b.text)
              .join('\n');
          })();
      return { text, mocked: false };
    } catch (error) {
      lastError = error;
      if (!isRetryable(error) || attempt === 2) break;
      const status = (error as { status?: number }).status;
      // 429s are usually per-minute rate limits — back off longer.
      await sleep(status === 429 ? 20_000 * (attempt + 1) : 1_000 * (attempt + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
