import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

const SETTINGS_FILE = path.resolve(process.cwd(), 'data', 'settings.json');

interface Settings {
  llmProvider?: 'anthropic' | 'openai';
  anthropicApiKey?: string;
  openaiApiKey?: string;
}

function read(): Settings {
  try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) as Settings; } catch { return {}; }
}

export function loadSettings(): void {
  const s = read();
  const c = config as { llmProvider?: string; anthropicApiKey?: string; openaiApiKey?: string };
  if (s.llmProvider) c.llmProvider = s.llmProvider;
  if (s.anthropicApiKey && !c.anthropicApiKey) c.anthropicApiKey = s.anthropicApiKey;
  if (s.openaiApiKey && !c.openaiApiKey) c.openaiApiKey = s.openaiApiKey;
}

export function saveSettings(patch: Settings): void {
  const merged = { ...read(), ...patch };
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(merged, null, 2));
  const c = config as { llmProvider?: string; anthropicApiKey?: string; openaiApiKey?: string };
  if (patch.llmProvider) c.llmProvider = patch.llmProvider;
  if (patch.anthropicApiKey) c.anthropicApiKey = patch.anthropicApiKey;
  if (patch.openaiApiKey) c.openaiApiKey = patch.openaiApiKey;
}

export function activeProvider(): 'anthropic' | 'openai' {
  return config.llmProvider === 'openai' ? 'openai' : 'anthropic';
}

export function providerKeySet(provider: 'anthropic' | 'openai'): boolean {
  return provider === 'openai' ? Boolean(config.openaiApiKey) : Boolean(config.anthropicApiKey);
}
