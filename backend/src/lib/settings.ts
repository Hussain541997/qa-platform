import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

const SETTINGS_FILE = path.resolve(process.cwd(), 'data', 'settings.json');

/** Load persisted runtime settings (API keys) into config at startup. */
export function loadSettings(): void {
  try {
    const raw = fs.readFileSync(SETTINGS_FILE, 'utf8');
    const s = JSON.parse(raw) as { anthropicApiKey?: string };
    if (s.anthropicApiKey && !config.anthropicApiKey) {
      (config as { anthropicApiKey?: string }).anthropicApiKey = s.anthropicApiKey;
    }
  } catch { /* no settings yet */ }
}

export function saveApiKey(key: string): void {
  fs.mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ anthropicApiKey: key }, null, 2));
  (config as { anthropicApiKey?: string }).anthropicApiKey = key;
}

export function apiKeySet(): boolean {
  return Boolean(config.anthropicApiKey);
}
