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
  recommendation?: unknown;
  scripts?: GeneratedFile[];
  ci?: GeneratedFile[];
  execution?: ExecutionResult;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'qa-platform.db');

const db = new Database(DB_FILE);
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
  persist();
  return project;
}

export function getProject(id: string): Project | undefined {
  return projects.get(id);
}

export function listProjects(): Project[] {
  return [...projects.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
