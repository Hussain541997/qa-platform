import { config } from '../config.js';
import { readSettings } from './settings.js';

/**
 * Story importers for external management tools. Each returns normalized
 * stories in the platform's shape so the rest of the pipeline (test cases,
 * scripts, execution) works unchanged.
 */

export interface ImportedStory {
  id: string;
  title: string;
  story: string;
  acceptanceCriteria?: string[];
  priority?: 'P0' | 'P1' | 'P2';
  rationale?: string;
  /** Management tool the story was imported from (absent = generated from PRD). */
  source?: string;
}

export type StoryProvider = 'jira' | 'ado' | 'linear' | 'github';

export interface ToolCredentials {
  jiraBaseUrl?: string;
  jiraEmail?: string;
  jiraToken?: string;
  adoOrg?: string;
  adoProject?: string;
  adoPat?: string;
  linearKey?: string;
  githubToken?: string;
}

export const PROVIDERS: StoryProvider[] = ['jira', 'ado', 'linear', 'github'];

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function basicAuth(user: string, pass: string): string {
  return 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
}

async function fetchJson(url: string, init: RequestInit, label: string): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`${label} ${res.status}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

function mapPriority(p?: string | number): 'P0' | 'P1' | 'P2' | undefined {
  if (p === undefined || p === null) return undefined;
  const s = String(p).toLowerCase();
  if (['highest', 'urgent', 'critical', 'blocker', '1', 'p0'].includes(s)) return 'P0';
  if (['high', 'major', '2', 'p1'].includes(s)) return 'P1';
  if (['medium', 'normal', 'average', '3', 'low', 'minor', '4', 'p2', 'lowest', 'trivial'].includes(s)) return 'P2';
  return undefined;
}

function toStory(raw: { id: string; title: string; body?: string; priority?: string | number; source: string }): ImportedStory {
  const body = raw.body ? stripHtml(raw.body).slice(0, 4000) : '';
  return {
    id: raw.id,
    title: raw.title || 'Untitled',
    story: `As a user, ${body ? body : `I want to complete ${raw.title}`} (imported from ${raw.source} ${raw.id}).`,
    acceptanceCriteria: body ? [body.slice(0, 300)] : undefined,
    priority: mapPriority(raw.priority),
    rationale: `Imported from ${raw.source}`,
    source: raw.source
  };
}

/* ---------------------------------- Jira ---------------------------------- */

async function importJira(creds: ToolCredentials, jql: string): Promise<ImportedStory[]> {
  const base = (creds.jiraBaseUrl ?? '').replace(/\/+$/, '');
  if (!base || !creds.jiraEmail || !creds.jiraToken) {
    throw new Error('Jira needs baseUrl + email + API token (configure in Settings → Tools)');
  }
  const url = `${base}/rest/api/2/search?jql=${encodeURIComponent(jql || 'project is not EMPTY ORDER BY created DESC')}&maxResults=50&fields=summary,description,priority,status`;
  const data = (await fetchJson(url, {
    headers: { Authorization: basicAuth(creds.jiraEmail, creds.jiraToken), Accept: 'application/json' }
  }, 'Jira')) as { issues?: Array<{ key: string; fields?: { summary?: string; description?: string; priority?: { name?: string } } }> };
  return (data.issues ?? []).map((i) => toStory({
    id: i.key,
    title: i.fields?.summary ?? '',
    body: i.fields?.description,
    priority: i.fields?.priority?.name,
    source: 'Jira'
  }));
}

/* ------------------------------ Azure DevOps ------------------------------ */

async function importAdo(creds: ToolCredentials, query: string): Promise<ImportedStory[]> {
  const org = (creds.adoOrg ?? '').replace(/\/+$/, '');
  const project = creds.adoProject;
  if (!org || !project || !creds.adoPat) {
    throw new Error('Azure DevOps needs org + project + PAT (configure in Settings → Tools)');
  }
  const wiql = query || `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = '${project}' AND [System.WorkItemType] <> 'Task' ORDER BY [System.ChangedDate] DESC`;
  const queryUrl = `${org}/${encodeURIComponent(project)}/_apis/wit/wiql?api-version=7.1`;
  const q = (await fetchJson(queryUrl, {
    method: 'POST',
    headers: { Authorization: basicAuth('', creds.adoPat), 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: wiql })
  }, 'ADO WIQL')) as { workItems?: Array<{ id: number }> };
  const ids = (q.workItems ?? []).slice(0, 50).map((w) => w.id);
  if (!ids.length) return [];

  const batchUrl = `${org}/${encodeURIComponent(project)}/_apis/wit/workitemsbatch?api-version=7.1`;
  const batch = (await fetchJson(batchUrl, {
    method: 'POST',
    headers: { Authorization: basicAuth('', creds.adoPat), 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids, fields: ['System.Id', 'System.Title', 'System.Description', 'Microsoft.VSTS.Common.Priority'] })
  }, 'ADO work items')) as { value?: Array<{ id: number; fields?: { 'System.Title'?: string; 'System.Description'?: string; 'Microsoft.VSTS.Common.Priority'?: number } }> };

  return (batch.value ?? []).map((w) => toStory({
    id: `ADO-${w.id}`,
    title: w.fields?.['System.Title'] ?? '',
    body: w.fields?.['System.Description'],
    priority: w.fields?.['Microsoft.VSTS.Common.Priority'],
    source: 'Azure DevOps'
  }));
}

/* --------------------------------- Linear --------------------------------- */

async function importLinear(creds: ToolCredentials, query: string): Promise<ImportedStory[]> {
  if (!creds.linearKey) throw new Error('Linear needs an API key (configure in Settings → Tools)');
  const filter = query
    ? `, filter: { ${query} }`
    : '';
  const gql = `query { issues(first: 50${filter}) { nodes { identifier title description priority } } }`;
  const data = (await fetchJson('https://api.linear.app/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: creds.linearKey },
    body: JSON.stringify({ query: gql })
  }, 'Linear')) as { data?: { issues?: { nodes?: Array<{ identifier: string; title: string; description?: string; priority?: number }> } } };
  const nodes = data.data?.issues?.nodes ?? [];
  return nodes.map((n) => toStory({
    id: n.identifier,
    title: n.title,
    body: n.description,
    priority: n.priority, // 0 none,1 urgent,2 high,3 medium,4 low
    source: 'Linear'
  }));
}

/* -------------------------------- GitHub ---------------------------------- */

async function importGithub(creds: ToolCredentials, repo: string): Promise<ImportedStory[]> {
  const token = creds.githubToken ?? config.githubToken;
  const [owner, repoName] = repo.split('/');
  if (!owner || !repoName) throw new Error('GitHub needs repo as owner/name (e.g. org/repo)');
  const data = (await fetchJson(
    `https://api.github.com/repos/${owner}/${repoName}/issues?state=open&per_page=50`,
    { headers: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) } },
    'GitHub'
  )) as Array<{ number: number; title: string; body?: string; labels?: Array<{ name: string }> }>;
  return data
    .filter((i) => !('pull_request' in i))
    .map((i) => toStory({
      id: `GH-${i.number}`,
      title: i.title,
      body: i.body,
      priority: i.labels?.some((l) => /p0|critical|urgent/i.test(l.name)) ? 'P0'
        : i.labels?.some((l) => /p1|high|bug/i.test(l.name)) ? 'P1' : undefined,
      source: 'GitHub Issues'
    }));
}

/* --------------------------------- entry ---------------------------------- */

export async function importStories(
  provider: StoryProvider,
  opts: { query?: string; repo?: string },
  creds?: ToolCredentials
): Promise<ImportedStory[]> {
  const c = { ...readSettings().tools, ...creds } as ToolCredentials;
  switch (provider) {
    case 'jira': return importJira(c, opts.query ?? '');
    case 'ado': return importAdo(c, opts.query ?? '');
    case 'linear': return importLinear(c, opts.query ?? '');
    case 'github': return importGithub(c, opts.repo ?? '');
    default: throw new Error(`Unknown provider: ${provider}`);
  }
}
