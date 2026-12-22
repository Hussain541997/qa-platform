import Anthropic from '@anthropic-ai/sdk';
import { config, llmEnabled } from '../config.js';

const client = llmEnabled ? new Anthropic({ apiKey: config.anthropicApiKey }) : null;

export interface LlmResult {
  text: string;
  /** true when the mock fallback produced the output (no API key). */
  mocked: boolean;
}

/**
 * Single entry point for all generation. Uses Claude when ANTHROPIC_API_KEY is
 * configured; otherwise returns deterministic mock output so the platform is
 * demoable end-to-end without a key.
 */
export async function complete(prompt: string, mockFn: () => string): Promise<LlmResult> {
  if (!client) return { text: mockFn(), mocked: true };
  const message = await client.messages.create({
    model: config.anthropicModel,
    max_tokens: 8192,
    messages: [{ role: 'user', content: prompt }]
  });
  const text = message.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('\n');
  return { text, mocked: false };
}
