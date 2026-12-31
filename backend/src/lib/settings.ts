import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

const SETTINGS_FILE = path.resolve(process.cwd(), 'data', 'settings.json');

export interface Settings {
  llmProvider?: 'anthropic' | 'openai' | 'custom';
  anthropicApiKey?: string;
  openaiApiKey?: string;
  customBaseUrl?: string;
  customApiKey?: string;
  customModel?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  /** Credentials for external story-import tools (Jira/ADO/Linear/GitHub). */
  tools?: {
    jiraBaseUrl?: string;
    jiraEmail?: string;
    jiraToken?: string;
    adoOrg?: string;
    adoProject?: string;
    adoPat?: string;
    linearKey?: string;
    githubToken?: string;
  };
}

export function readSettings(): Settings {
  return read();
}

function read(): Settings {
  try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) as Settings; } catch { return {}; }
}

export function loadSettings(): void {
  const s = read();
  const c = config as Record<string, unknown>;
  if (s.llmProvider) c.llmProvider = s.llmProvider;
  if (s.anthropicApiKey && !c.anthropicApiKey) c.anthropicApiKey = s.anthropicApiKey;
  if (s.openaiApiKey && !c.openaiApiKey) c.openaiApiKey = s.openaiApiKey;
  if (s.customBaseUrl) c.customBaseUrl = s.customBaseUrl;
  if (s.customApiKey) c.customApiKey = s.customApiKey;
  if (s.customModel) c.customModel = s.customModel;
  if (s.geminiApiKey && !c.geminiApiKey) c.geminiApiKey = s.geminiApiKey;
  if (s.geminiModel) c.geminiModel = s.geminiModel;
}

export function saveSettings(patch: Settings): void {
  const merged = { ...read(), ...patch };
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(merged, null, 2));
  const c = config as Record<string, unknown>;
  for (const k of ['llmProvider', 'anthropicApiKey', 'openaiApiKey', 'customBaseUrl', 'customApiKey', 'customModel'] as const) {
    if (patch[k] !== undefined) c[k] = patch[k];
  }
  if (patch.geminiApiKey !== undefined) c.geminiApiKey = patch.geminiApiKey;
  if (patch.geminiModel !== undefined) c.geminiModel = patch.geminiModel;
}

export function activeProvider(): 'anthropic' | 'openai' | 'custom' | 'gemini' {
  const p = config.llmProvider;
  return p === 'openai' || p === 'custom' || p === 'gemini' ? p : 'anthropic';
}

export function providerKeySet(provider: string): boolean {
  if (provider === 'openai') return Boolean(config.openaiApiKey);
  if (provider === 'custom') return Boolean(config.customApiKey);
  if (provider === 'gemini') return Boolean(config.geminiApiKey);
  return Boolean(config.anthropicApiKey);
}
