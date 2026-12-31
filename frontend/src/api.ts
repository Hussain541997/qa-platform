const BASE = '/api';

const TOKEN_KEY = 'tf_api_token';

function authHeaders(): Record<string, string> {
  const t = localStorage.getItem(TOKEN_KEY);
  return t ? { Authorization: `Bearer ${t}` } : {};
}

async function req<T>(path: string, options?: RequestInit): Promise<T> {
  let res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: { ...(options?.headers ?? {}), ...authHeaders() }
  });
  if (res.status === 401 && !localStorage.getItem(TOKEN_KEY)) {
    const token = window.prompt('This server requires an API token:');
    if (token) {
      localStorage.setItem(TOKEN_KEY, token.trim());
      res = await fetch(`${BASE}${path}`, {
        ...options,
        headers: { ...(options?.headers ?? {}), ...authHeaders() }
      });
    }
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
  return body as T;
}

const json = (method: string, data: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data)
});

export interface ExecutionResult {
  supported: boolean;
  framework?: string;
  reason?: string;
  stats?: { expected: number; unexpected: number; flaky: number; skipped: number; durationMs: number };
  failures?: Array<{ title: string; file?: string; error?: string }>;
  artifacts?: Array<{ name: string; kind: 'trace' | 'video' | 'screenshot'; label: string }>;
  filesWritten?: number;
  filesSkipped?: number;
  durationMs?: number;
  ranAt?: string;
}

export interface Project {
  id: string;
  appName?: string;
  targetUrl?: string;
  execution?: ExecutionResult;
  executionOptions?: { trace?: boolean; video?: boolean; screenshot?: boolean };
  prd?: { fileName: string; text: string; charCount: number };
  stories?: unknown;
  testCases?: unknown;
  repo?: { repoUrl?: string; detectedFrameworks?: string[]; signals?: { ciSystems?: string[]; languages?: string[] } };
  pullRequest?: { url: string; number: number; branch: string };
  recommendation?: Array<{ framework: string; score: number; reasons: string[] }>;
  framework?: string;
  selection?: {
    framework?: string;
    designPattern?: 'page-object-model' | 'screenplay' | 'linear';
    language?: 'typescript' | 'javascript' | 'java' | 'python' | 'csharp';
    ciSystem?: string;
  };
  scripts?: Array<{ path: string; content: string }>;
  scriptsMeta?: { framework?: string; designPattern?: string; language?: string; casesKey?: string; at?: string };
  casesMeta?: { storiesKey?: string; at?: string };
  ci?: Array<{ path: string; content: string }>;
  ciMeta?: { ciSystem?: string; at?: string };
}

export interface ProjectSummary {
  id: string;
  appName?: string;
  targetUrl?: string;
  createdAt: string;
  framework?: string;
  prdFile?: string;
  stories: number;
  testCases: number;
  hasScripts: boolean;
  hasCi: boolean;
  executed: boolean;
  pullRequest?: string;
}

export interface ToolSettings {
  jiraBaseUrl?: string; jiraEmail?: string; jiraToken?: string;
  adoOrg?: string; adoProject?: string; adoPat?: string;
  linearKey?: string; githubToken?: string;
  [k: string]: string | undefined;
}

export const api = {
  getSettings: () =>
    req<{ provider: string; anthropicKeySet: boolean; openaiKeySet: boolean; providers: string[]; tools: ToolSettings }>('/settings'),
  setApiKey: (provider: string, apiKey: string, extra?: { baseUrl?: string; model?: string }) =>
    req<{ ok: boolean; provider: string; keySet: boolean }>('/settings', json('POST', { provider, apiKey, ...extra })),
  saveTools: (tools: ToolSettings) =>
    req<{ ok: boolean }>('/settings', json('POST', { tools })),
  health: () => req<{ ok: boolean; llm: string }>('/health'),
  listProjects: () => req<ProjectSummary[]>('/projects'),
  createProject: (appName?: string, targetUrl?: string) =>
    req<Project>('/projects', json('POST', { appName, targetUrl })),
  execute: (id: string) => req<ExecutionResult>(`/projects/${id}/execute`, { method: 'POST' }),
  selfHeal: (id: string) =>
    req<{ updated: string[]; mocked: boolean }>(`/projects/${id}/self-heal`, { method: 'POST' }),
  updateProject: (id: string, body: { appName?: string; targetUrl?: string; executionOptions?: { trace?: boolean; video?: boolean; screenshot?: boolean } }) =>
    req<Project>(`/projects/${id}`, json('PATCH', body)),
  exportFiles: (id: string) =>
    req<{ projectId: string; appName?: string; files: Array<{ path: string; content: string }> }>(
      `/projects/${id}/export`
    ),
  getProject: (id: string) => req<Project>(`/projects/${id}`),
  deleteProject: (id: string) => req<{ ok: boolean }>(`/projects/${id}`, { method: 'DELETE' }),
  uploadPrd: (id: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return req<{ ok: boolean; charCount: number }>(`/projects/${id}/prd`, { method: 'POST', body: form });
  },
  pastePrd: (id: string, text: string) =>
    req<{ ok: boolean; charCount: number }>(`/projects/${id}/prd`, json('POST', { text })),
  prdFromUrl: (id: string, url: string) =>
    req<{ ok: boolean; charCount: number }>(`/projects/${id}/prd`, json('POST', { url })),
  createPR: (id: string, repoUrl?: string) =>
    req<{ url: string; number: number; branch: string }>(`/projects/${id}/pr`, json('POST', { repoUrl })),
  stories: (id: string) => req<{ stories: unknown }>(`/projects/${id}/stories`, { method: 'POST' }),
  importStories: (id: string, body: { provider: string; query?: string; repo?: string; mode?: 'append' | 'replace' }) =>
    req<{ count: number; total: number; stories: unknown }>(`/projects/${id}/import-stories`, json('POST', body)),
  updateStories: (id: string, stories: unknown[]) =>
    req<{ ok: boolean; count: number }>(`/projects/${id}/stories`, json('PUT', { stories })),
  testCases: (id: string) => req<{ testCases: unknown }>(`/projects/${id}/test-cases`, { method: 'POST' }),
  analyzeRepo: (id: string, repoUrl: string, appType?: string, teamLanguage?: string) =>
    req<{ repo: unknown; recommendation: Project['recommendation'] }>(
      `/projects/${id}/repo`,
      json('POST', { repoUrl, appType, teamLanguage })
    ),
  recommend: (id: string, body: Record<string, unknown>) =>
    req<{ recommendation: Project['recommendation']; selected: string }>(`/projects/${id}/recommend`, json('POST', body)),
  scripts: (id: string, framework?: string) =>
    req<{ framework: string; files: Array<{ path: string; content: string }> }>(
      `/projects/${id}/scripts`,
      json('POST', { framework })
    ),
  updateScript: (id: string, path: string, content: string) =>
    req<{ ok: boolean; path: string; syntaxOk: boolean; errors: string[] }>(
      `/projects/${id}/scripts`,
      { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, content }) }
    ),
  select: (id: string, body: { framework?: string; designPattern?: string; language?: string; ciSystem?: string }) =>
    req<{ selection: Project['selection']; framework?: string }>(`/projects/${id}/select`, json('POST', body)),
  reportUrl: (id: string, format?: string) =>
    `/api/projects/${id}/report${format ? `?format=${format}` : ''}`,
  downloadUrl: (id: string) => `/api/projects/${id}/download`,
  allureUrl: (id: string) => `/api/projects/${id}/allure`,
  artifactUrl: (id: string, name: string) =>
    `/api/projects/${id}/artifact?name=${encodeURIComponent(name)}`,
  ci: (id: string, ciSystem?: string, framework?: string, opts?: {
    slackWebhook?: string; email?: string; schedule?: string;
    onPush?: boolean; onPr?: boolean; manual?: boolean;
    browsers?: string[]; environment?: string;
  }) =>
    req<{ files: Array<{ path: string; content: string }>; ciSystem?: string }>(
      `/projects/${id}/ci`,
      json('POST', { ciSystem, framework, ...opts })
    )
};
