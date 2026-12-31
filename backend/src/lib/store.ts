import Database from 'better-sqlite3';
import path from 'node:path';

/**
 * Project store backed by SQLite (data/qa-platform.db). Each project is stored
 * as a JSON blob — simple and schema-flexible while the model evolves.
 */

export interface GeneratedFile {
  path: string;
  content: string;
}

export interface ExecutionResult {
  supported: boolean;
  framework?: string;
  reason?: string;
  stats?: { expected: number; unexpected: number; flaky: number; skipped: number; durationMs: number };
  failures?: Array<{ title: string; file?: string; error?: string }>;
  /** Per-test outcomes when the runner exposes them (Playwright/Cypress/pytest). */
  tests?: Array<{ title: string; file?: string; status: 'passed' | 'failed' | 'skipped' | 'flaky'; durationMs?: number; error?: string }>;
  /** Playwright artifacts retained for failed tests (traces/videos/screenshots). */
  artifacts?: Array<{ name: string; kind: 'trace' | 'video' | 'screenshot'; label: string }>;
  filesWritten?: number;
  filesSkipped?: number;
  durationMs?: number;
  ranAt?: string;
}

export interface Project {
  id: string;
  createdAt: string;
  appName?: string;
  /** Base URL the generated UI tests should run against. */
  targetUrl?: string;
  /** GitHub PR created from generated artifacts, if any. */
  pullRequest?: { url: string; number: number; branch: string };
  prd?: { fileName: string; text: string; charCount: number };
  repo?: unknown;
  stories?: unknown;
  scenarios?: unknown;
  testCases?: unknown;
  framework?: string;
  /** User/recommendation-selected generation options. */
  selection?: {
    framework?: string;
    designPattern?: 'page-object-model' | 'screenplay' | 'linear';
    language?: 'typescript' | 'javascript' | 'java' | 'python' | 'csharp';
    ciSystem?: string;
  };
  recommendation?: unknown;
  scripts?: GeneratedFile[];
  /** Settings the scripts were generated with — UI flags staleness on mismatch. */
  scriptsMeta?: { framework?: string; designPattern?: string; language?: string; casesKey?: string; at?: string };
  ci?: GeneratedFile[];
  ciMeta?: { ciSystem?: string; at?: string };
  /** Settings the test cases were generated from — UI flags staleness on story changes. */
  casesMeta?: { storiesKey?: string; at?: string };
  execution?: ExecutionResult;
  /** Per-project artifact capture toggles (default: all on for failures). */
  executionOptions?: { trace?: boolean; video?: boolean; screenshot?: boolean };
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'qa-platform.db');

const db = new Database(DB_FILE);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL
  )
`);

const projects = new Map<string, Project>();
{
  const rows = db.prepare('SELECT data FROM projects').all() as Array<{ data: string }>;
  for (const row of rows) {
    try {
      const p = JSON.parse(row.data) as Project;
      projects.set(p.id, p);
    } catch { /* skip corrupt rows */ }
  }
}

const upsert = db.prepare(
  'INSERT INTO projects (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data'
);
const remove = db.prepare('DELETE FROM projects WHERE id = ?');

/** Persist a single project (call after mutating it). */
export function save(project: Project): void {
  upsert.run(project.id, JSON.stringify(project));
}

/** Persist all in-memory projects — used for bulk safety nets. */
export function persist(): void {
  const tx = db.transaction(() => {
    for (const p of projects.values()) upsert.run(p.id, JSON.stringify(p));
  });
  tx();
}

export function createProject(): Project {
  const id = crypto.randomUUID();
  const project: Project = { id, createdAt: new Date().toISOString() };
  projects.set(id, project);
  save(project);
  return project;
}

export function getProject(id: string): Project | undefined {
  return projects.get(id);
}

export function listProjects(): Project[] {
  return [...projects.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Stable key for a stories array — djb2 over joined IDs. Used for staleness checks. */
export function storiesKey(stories: unknown): string {
  const ids = (Array.isArray(stories) ? stories : [])
    .map((s) => (s as { id?: string })?.id ?? '')
    .join(',');
  let h = 5381;
  for (let i = 0; i < ids.length; i++) h = ((h << 5) + h + ids.charCodeAt(i)) >>> 0;
  return `${ids.split(',').length}:${h.toString(16)}`;
}

/** Same for the test-case set (IDs + storyIds). */
export function casesKey(testCases: unknown): string {
  const tc = (testCases as { testCases?: Array<{ id?: string; storyId?: string }> })?.testCases ?? [];
  const ids = tc.map((c) => `${c.id ?? ''}:${c.storyId ?? ''}`).join(',');
  let h = 5381;
  for (let i = 0; i < ids.length; i++) h = ((h << 5) + h + ids.charCodeAt(i)) >>> 0;
  return `${tc.length}:${h.toString(16)}`;
}

export function deleteProject(id: string): boolean {
  if (!projects.delete(id)) return false;
  remove.run(id);
  return true;
}
