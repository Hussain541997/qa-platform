import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, type Project, type ProjectSummary, type ToolSettings } from './api';

const STEPS = ['Start', 'PRD', 'Stories', 'Test Cases', 'Framework', 'Scripts', 'CI/CD', 'Execute', 'Report'];

const STEP_META: Array<{ icon: string; title: string; desc: string }> = [
  { icon: '🚀', title: 'Start a project', desc: 'Name the app, link the codebase repo for AI analysis, and set the URL tests will target.' },
  { icon: '📄', title: 'Upload PRD', desc: 'PDF, DOCX, TXT or Markdown — paste text, upload a file, or fetch from a URL. This is the source of truth for everything generated.' },
  { icon: '📖', title: 'User stories', desc: 'AI extracts user stories with acceptance criteria and priorities — or import tickets from Jira, Azure DevOps, Linear or GitHub.' },
  { icon: '🧪', title: 'Test scenarios & cases', desc: 'Equivalence, boundary, negative and state-transition techniques are applied systematically per story.' },
  { icon: '🧭', title: 'Framework recommendation', desc: 'The engine scores frameworks against your repo signals — override framework, design pattern, language and CI system.' },
  { icon: '🛠️', title: 'Generate scripts', desc: 'Framework-aware, repo-convention-matching test code with page objects, fixtures and DOM-verified locators. Editable inline.' },
  { icon: '⚙️', title: 'CI/CD pipeline', desc: 'Configure triggers, schedules, browser matrix, notifications and environments for your team\u2019s pipeline.' },
  { icon: '▶️', title: 'Execute generated tests', desc: 'Real browser runs with traces, videos and screenshots on failure — plus AI self-healing for broken specs.' },
  { icon: '📊', title: 'Report', desc: 'Traceability matrix, multi-format reports (HTML/JSON/JUnit/CSV/Markdown) and a downloadable project archive.' }
];

function StepHead({ step, children }: { step: number; children?: React.ReactNode }) {
  const meta = STEP_META[step];
  return (
    <div className="step-head">
      <span className="step-icon">{meta.icon}</span>
      <div>
        <div className="step-heading-row">
          <h2>{meta.title}</h2>
          <span className="step-tag">Step {step + 1} / {STEPS.length}</span>
        </div>
        <p className="step-desc">{meta.desc}</p>
        {children}
      </div>
    </div>
  );
}

interface Story {
  id: string;
  title?: string;
  story: string;
  acceptanceCriteria?: string[];
  priority?: string;
  /** Management tool the story was imported from (absent = PRD-generated). */
  source?: string;
  rationale?: string;
}
interface TestCase {
  id: string;
  title: string;
  storyId?: string;
  priority?: string;
  type?: string;
  preconditions?: string[];
  steps?: string[];
  expectedResults?: string[];
}
interface TestCases {
  scenarios?: Array<{ id: string; title: string; technique?: string }>;
  testCases?: TestCase[];
}

interface Toast {
  id: number;
  message: string;
  kind: 'ok' | 'error';
}

export default function App() {
  const [view, setView] = useState<'home' | 'wizard'>('home');
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [step, setStep] = useState(0);
  const [project, setProject] = useState<Project | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState('');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [llm, setLlm] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [keySet, setKeySet] = useState(false);
  const [provider, setProvider] = useState('anthropic');
  const [customBase, setCustomBase] = useState('');
  const [customModel, setCustomModel] = useState('');
  const [toolsOpen, setToolsOpen] = useState(false);
  const [toolCreds, setToolCreds] = useState<ToolSettings>({});
  const [importProvider, setImportProvider] = useState('jira');
  const [importQuery, setImportQuery] = useState('');
  const [importRepo, setImportRepo] = useState('');
  const [importMode, setImportMode] = useState<'replace' | 'append'>('replace');
  const [storyFilter, setStoryFilter] = useState<string>('all');

  // wizard state
  const [appName, setAppName] = useState('');
  const [targetUrl, setTargetUrl] = useState('');
  const [prdText, setPrdText] = useState('');
  const [prdUrl, setPrdUrl] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [repoUrl, setRepoUrl] = useState('');
  const [appType, setAppType] = useState('web');
  const [teamLanguage] = useState('typescript');
  const [selectedFramework, setSelectedFramework] = useState('');
  const [designPattern, setDesignPattern] = useState('page-object-model');
  const [language, setLanguage] = useState('typescript');
  const [ciSystem, setCiSystem] = useState('github-actions');
  const [slackWebhook, setSlackWebhook] = useState('');
  const [notifyEmail, setNotifyEmail] = useState('');
  const [scheduleCron, setScheduleCron] = useState('');
  const [envName, setEnvName] = useState('');
  const [browsers, setBrowsers] = useState<string[]>(['chromium']);
  const [trigPush, setTrigPush] = useState(true);
  const [trigPr, setTrigPr] = useState(true);
  const [trigManual, setTrigManual] = useState(true);
  const [openFile, setOpenFile] = useState('');
  const [editFile, setEditFile] = useState<{ path: string; content: string } | null>(null);
  const [editErrors, setEditErrors] = useState<string[]>([]);
  const [expandedCase, setExpandedCase] = useState('');
  const [search, setSearch] = useState('');
  const [copied, setCopied] = useState('');
  const [dragOver, setDragOver] = useState(false);

  const loadProjects = useCallback(async () => {
    try {
      setProjects(await api.listProjects());
    } catch { /* backend may be offline */ }
  }, []);

  useEffect(() => {
    api.health().then((h) => setLlm(h.llm)).catch(() => setLlm('backend offline'));
    api.getSettings().then((s) => { setKeySet(s[s.provider === 'openai' ? 'openaiKeySet' : 'anthropicKeySet']); setProvider(s.provider); setToolCreds(s.tools ?? {}); }).catch(() => {});
    loadProjects();
  }, [loadProjects]);

  const toast = useCallback((message: string, kind: 'ok' | 'error' = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, message, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4000);
  }, []);

  const stories = useMemo(() => {
    const s = project?.stories;
    return Array.isArray(s) ? (s as Story[]) : [];
  }, [project]);

  const cases = useMemo(() => {
    const c = project?.testCases as TestCases | undefined;
    return c?.testCases ?? [];
  }, [project]);

  const scenarios = useMemo(() => {
    const c = project?.testCases as TestCases | undefined;
    return c?.scenarios ?? [];
  }, [project]);

  const recommendations = project?.recommendation ?? [];
  const files = [...(project?.scripts ?? []), ...(project?.ci ?? [])];

  /** djb2 key over joined story IDs — must match backend storiesKey(). */
  const storiesKeyOf = (list: Story[]): string => {
    const ids = list.map((s) => s.id ?? '').join(',');
    let h = 5381;
    for (let i = 0; i < ids.length; i++) h = ((h << 5) + h + ids.charCodeAt(i)) >>> 0;
    return `${list.length}:${h.toString(16)}`;
  };
  /** djb2 key over "id:storyId" pairs — must match backend casesKey(). */
  const casesKeyOf = (list: TestCase[]): string => {
    const ids = list.map((c) => `${c.id ?? ''}:${c.storyId ?? ''}`).join(',');
    let h = 5381;
    for (let i = 0; i < ids.length; i++) h = ((h << 5) + h + ids.charCodeAt(i)) >>> 0;
    return `${list.length}:${h.toString(16)}`;
  };
  /** Cases were generated from a different story set — regenerate to realign. */
  const casesStale = !!(cases.length && project?.casesMeta?.storiesKey && project.casesMeta.storiesKey !== storiesKeyOf(stories));
  /** Scripts were generated from a different case set. */
  const scriptsCasesStale = !!(project?.scripts?.length && project.scriptsMeta?.casesKey && cases.length && project.scriptsMeta.casesKey !== casesKeyOf(cases));

  /** Normalize a failure's file path to a generated-script path for matching. */
  const normFailPath = (p?: string) =>
    (p ?? '').replace(/\\/g, '/').replace(/^tests\/generated\/[^/]+\//, '');
  const failingPaths = useMemo(() => {
    const s = new Set<string>();
    for (const f of project?.execution?.failures ?? []) {
      const n = normFailPath(f.file);
      if (n) s.add(n);
    }
    return s;
  }, [project?.execution]);
  const failuresFor = (path: string) =>
    (project?.execution?.failures ?? []).filter((f) => normFailPath(f.file) === path);

  /** True when generated artifacts were built with different settings than current selections. */
  const scriptsStale = Boolean(
    project?.scriptsMeta && project.scripts?.length && (
      (project.scriptsMeta.framework && project.scriptsMeta.framework !== (selectedFramework || project.framework)) ||
      (project.scriptsMeta.designPattern && project.scriptsMeta.designPattern !== designPattern) ||
      (project.scriptsMeta.language && project.scriptsMeta.language !== language) ||
      scriptsCasesStale
    )
  );
  const ciStale = Boolean(project?.ciMeta?.ciSystem && project.ci?.length && project.ciMeta.ciSystem !== ciSystem);

  /** Short per-step status shown under the sidebar nav item. */
  const stepStatus = (i: number): string => {
    switch (i) {
      case 1: return project?.prd ? `${project.prd.charCount} chars` : '';
      case 2: return stories.length ? `${stories.length} stories` : '';
      case 3: return cases.length ? `${cases.length} cases` : '';
      case 4: return project?.framework ?? (recommendations[0]?.framework ?? '');
      case 5: return project?.scripts?.length ? `${project.scripts.length} files` : '';
      case 6: return project?.ci?.length ? 'pipeline ready' : '';
      case 7: {
        const s = project?.execution?.stats;
        return s ? `${s.expected}✓ ${s.unexpected}✗` : '';
      }
      default: return '';
    }
  };

  /** Whether credentials for a management tool look configured (masked counts as set). */
  const toolConfigured = (p: string): boolean => {
    const set = (v?: string) => !!v && v !== '';
    switch (p) {
      case 'jira': return set(toolCreds.jiraBaseUrl) && set(toolCreds.jiraEmail) && set(toolCreds.jiraToken);
      case 'ado': return set(toolCreds.adoOrg) && set(toolCreds.adoProject) && set(toolCreds.adoPat);
      case 'linear': return set(toolCreds.linearKey);
      case 'github': return set(toolCreds.githubToken); // GITHUB_TOKEN env is a server-side fallback
      default: return false;
    }
  };

  /** Deep links into the repo's actual CI system. */
  const ciLinks = useMemo(() => {
    const url = project?.repo?.repoUrl;
    if (!url) return [] as Array<{ label: string; href: string }>;
    const base = url.replace(/\/+$/, '');
    if (/github\.com/i.test(base)) return [{ label: 'Open GitHub Actions', href: `${base}/actions` }];
    if (/gitlab\.com/i.test(base)) return [{ label: 'Open GitLab Pipelines', href: `${base}/-/pipelines` }];
    return [{ label: 'Open CI server', href: base }];
  }, [project?.repo?.repoUrl]);

  async function run(label: string, fn: () => Promise<unknown>, okMsg?: string) {
    setBusy(true);
    setBusyLabel(label);
    try {
      await fn();
      if (okMsg) toast(okMsg);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setBusy(false);
      setBusyLabel('');
    }
  }

  async function refresh() {
    if (project) setProject(await api.getProject(project.id));
    await loadProjects();
  }

  function openProject(id: string) {
    run('Loading project…', async () => {
      const p = await api.getProject(id);
      setProject(p);
      setAppName(p.appName ?? '');
      setTargetUrl(p.targetUrl ?? '');
      setSelectedFramework(p.framework ?? '');
      setDesignPattern(p.selection?.designPattern ?? 'page-object-model');
      setLanguage(p.selection?.language ?? 'typescript');
      const detectedCi = (p.repo as { signals?: { ciSystems?: string[] } } | undefined)?.signals?.ciSystems?.[0]?.toLowerCase() ?? '';
      setCiSystem(
        p.selection?.ciSystem ??
        (detectedCi.includes('gitlab') ? 'gitlab-ci' : detectedCi.includes('jenkins') ? 'jenkins' : 'github-actions')
      );
      const rec = p.recommendation?.[0]?.framework;
      if (!selectedFramework && rec) setSelectedFramework(rec);
      // Resume at the first incomplete step (computed from the freshly loaded project).
      const caseCount = (p.testCases as TestCases | undefined)?.testCases?.length ?? 0;
      const idx =
        !p.prd ? 1 :
        !Array.isArray(p.stories) || p.stories.length === 0 ? 2 :
        caseCount === 0 ? 3 :
        !(p.scripts?.length) ? 5 :
        !(p.ci?.length) ? 6 :
        !p.execution ? 7 : 8;
      setStep(idx);
      setView('wizard');
    });
  }

  function newProject() {
    setProject(null);
    setStep(0);
    setAppName('');
    setTargetUrl('');
    setPrdText('');
    setPrdUrl('');
    setFile(null);
    setSelectedFramework('');
    setDesignPattern('page-object-model');
    setLanguage('typescript');
    setCiSystem('github-actions');
    setEditFile(null);
    setEditErrors([]);
    setOpenFile('');
    setExpandedCase('');
    setSearch('');
    setView('wizard');
  }

  function deleteProjectCard(id: string, name?: string) {
    if (!window.confirm(`Delete project "${name ?? id}"? This cannot be undone.`)) return;
    run('Deleting project…', async () => {
      await api.deleteProject(id);
      await loadProjects();
      toast('Project deleted');
    });
  }

  async function copyText(text: string, key: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied(''), 1500);
    } catch {
      toast('Copy failed', 'error');
    }
  }

  const canNext = [
    Boolean(project),
    Boolean(project?.prd),
    stories.length > 0,
    cases.length > 0,
    Boolean(selectedFramework || project?.framework),
    (project?.scripts?.length ?? 0) > 0,
    true,
    Boolean(project?.execution?.stats || project?.execution?.reason),
    false
  ][step];

  /* ---------------------------------- HOME ---------------------------------- */
  if (view === 'home') {
    return (
      <div className="home">
        <header className="home-header">
          <div>
            <p className="home-kicker">AI-driven QA automation</p>
            <h1>TestForge AI</h1>
            <p className="sub">PRD → Stories → Test Cases → Framework → Scripts → CI/CD → Execution → Report</p>
          </div>
          <div className="row">
            <span className="llm-badge" title="LLM mode">{llm}</span>
            <span className="api-key-box">
              <select value={provider} onChange={(e) => { setProvider(e.target.value); setKeySet(false); setApiKey(''); }} aria-label="LLM provider" style={{ width: 'auto', padding: '8px 10px', fontSize: 12.5 }}>
                <option value="anthropic">Claude</option>
                <option value="openai">OpenAI / Codex</option>
                <option value="custom">Custom (Groq, DeepSeek, Ollama…)</option>
                <option value="gemini">Gemini (Google AI Studio)</option>
              </select>
              {(provider === 'custom' || provider === 'gemini') && (
                <>
                  {provider === 'custom' && (
                    <input style={{ width: 170 }} placeholder="Base URL (…/v1)" value={customBase} onChange={(e) => setCustomBase(e.target.value)} />
                  )}
                  <input style={{ width: 140 }} placeholder="Model" value={customModel} onChange={(e) => setCustomModel(e.target.value)} />
                </>
              )}
              <input
                type="password"
                placeholder={keySet ? 'Key saved — enter to replace' : provider === 'openai' ? 'Paste OpenAI API key…' : 'Paste Anthropic API key…'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
              />
              <button
                className="ghost"
                disabled={!apiKey.trim() || busy}
                onClick={() =>
                  run('Saving API key…', async () => {
                    await api.setApiKey(provider, apiKey.trim(), {
                      baseUrl: provider === 'custom' ? customBase || undefined : undefined,
                      model: provider === 'custom' || provider === 'gemini' ? customModel || undefined : undefined
                    });
                    setKeySet(true);
                    setApiKey('');
                    const h = await api.health();
                    setLlm(h.llm);
                    toast('API key saved — real AI generation enabled');
                  })
                }
              >
                Save key
              </button>
            </span>
            <button className="primary" onClick={newProject}>+ New project</button>
          </div>
        </header>

        {toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.message}</div>)}
        {busy && <div className="busy-overlay"><div className="spinner" />{busyLabel}</div>}

        <div className="tools-panel">
          <button className="tools-toggle" onClick={() => setToolsOpen((o) => !o)}>
            🔌 Management tool credentials {toolsOpen ? '▾' : '▸'}
            <span className="muted" style={{ fontWeight: 400, marginLeft: 8 }}>Jira · Azure DevOps · Linear · GitHub — for story import</span>
          </button>
          {toolsOpen && (
            <div className="tools-grid">
              <label className="field-label">Jira — site URL</label>
              <input placeholder="https://yourco.atlassian.net" value={toolCreds.jiraBaseUrl ?? ''} onChange={(e) => setToolCreds({ ...toolCreds, jiraBaseUrl: e.target.value })} />
              <label className="field-label">Jira — email</label>
              <input placeholder="you@company.com" value={toolCreds.jiraEmail ?? ''} onChange={(e) => setToolCreds({ ...toolCreds, jiraEmail: e.target.value })} />
              <label className="field-label">Jira — API token</label>
              <input type="password" placeholder={toolCreds.jiraToken === '•••set•••' ? 'Token saved' : 'Paste token…'} value={toolCreds.jiraToken === '•••set•••' ? '' : (toolCreds.jiraToken ?? '')} onChange={(e) => setToolCreds({ ...toolCreds, jiraToken: e.target.value })} />
              <label className="field-label">ADO — org URL</label>
              <input placeholder="https://dev.azure.com/yourorg" value={toolCreds.adoOrg ?? ''} onChange={(e) => setToolCreds({ ...toolCreds, adoOrg: e.target.value })} />
              <label className="field-label">ADO — project</label>
              <input placeholder="Project name" value={toolCreds.adoProject ?? ''} onChange={(e) => setToolCreds({ ...toolCreds, adoProject: e.target.value })} />
              <label className="field-label">ADO — PAT</label>
              <input type="password" placeholder={toolCreds.adoPat === '•••set•••' ? 'PAT saved' : 'Paste PAT…'} value={toolCreds.adoPat === '•••set•••' ? '' : (toolCreds.adoPat ?? '')} onChange={(e) => setToolCreds({ ...toolCreds, adoPat: e.target.value })} />
              <label className="field-label">Linear — API key</label>
              <input type="password" placeholder={toolCreds.linearKey === '•••set•••' ? 'Key saved' : 'lin_api_…'} value={toolCreds.linearKey === '•••set•••' ? '' : (toolCreds.linearKey ?? '')} onChange={(e) => setToolCreds({ ...toolCreds, linearKey: e.target.value })} />
              <label className="field-label">GitHub — token (optional)</label>
              <input type="password" placeholder={toolCreds.githubToken === '•••set•••' ? 'Token saved — GITHUB_TOKEN env also works' : 'ghp_… (falls back to GITHUB_TOKEN env)'} value={toolCreds.githubToken === '•••set•••' ? '' : (toolCreds.githubToken ?? '')} onChange={(e) => setToolCreds({ ...toolCreds, githubToken: e.target.value })} />
              <div className="row" style={{ gridColumn: '1 / -1' }}>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    run('Saving tool credentials…', async () => {
                      // Server treats '•••set•••' as keep, '' as clear, values as set.
                      await api.saveTools(toolCreds);
                      const s = await api.getSettings();
                      setToolCreds(s.tools ?? {});
                      toast('Tool credentials saved');
                    })
                  }
                >
                  Save credentials
                </button>
                <span className="muted" style={{ fontSize: 12 }}>Secrets are stored locally in data/settings.json and masked in the UI.</span>
              </div>
            </div>
          )}
        </div>

        {projects.length > 0 && (
          <input
            className="project-search"
            placeholder="Search projects by name, framework or PRD…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        )}

        <div className="project-grid">
          {projects
            .filter((p) => {
              if (!search.trim()) return true;
              const q = search.toLowerCase();
              return (
                (p.appName ?? '').toLowerCase().includes(q) ||
                (p.framework ?? '').toLowerCase().includes(q) ||
                (p.prdFile ?? '').toLowerCase().includes(q)
              );
            })
            .map((p) => (
            <div
              key={p.id}
              className="project-card"
              role="button"
              tabIndex={0}
              onClick={() => openProject(p.id)}
              onKeyDown={(e) => { if (e.key === 'Enter') openProject(p.id); }}
            >
              <div className="project-card-head">
                <strong>{p.appName ?? 'Untitled project'}</strong>
                <span className="project-card-actions">
                  {p.framework && <span className="badge">{p.framework}</span>}
                  <button
                    className="icon-btn"
                    title="Delete project"
                    onClick={(e) => { e.stopPropagation(); deleteProjectCard(p.id, p.appName); }}
                  >
                    ✕
                  </button>
                </span>
              </div>
              <div className="project-card-meta muted">
                {new Date(p.createdAt).toLocaleDateString()}
                {p.targetUrl && <> · <span className="truncate">{p.targetUrl.replace(/^https?:\/\//, '')}</span></>}
              </div>
              <div className="project-card-stats">
                <span>{p.stories} stories</span>
                <span>{p.testCases} cases</span>
                {p.hasScripts && <span className="ok">scripts ✓</span>}
                {p.hasCi && <span className="ok">ci ✓</span>}
                {p.executed && <span className="ok">executed ✓</span>}
                {p.pullRequest && <span className="badge pr">PR</span>}
              </div>
            </div>
          ))}
          {projects.length === 0 && (
            <div className="empty-state">
              <span className="empty-icon">🧪</span>
              <p className="muted">No projects yet. Create one to start the pipeline.</p>
            </div>
          )}
          {projects.length > 0 && search.trim() &&
            projects.filter((p) => {
              const q = search.toLowerCase();
              return (p.appName ?? '').toLowerCase().includes(q) ||
                (p.framework ?? '').toLowerCase().includes(q) ||
                (p.prdFile ?? '').toLowerCase().includes(q);
            }).length === 0 && (
            <div className="empty-state">
              <p className="muted">No projects match "{search}".</p>
            </div>
          )}
        </div>
      </div>
    );
  }

  /* --------------------------------- WIZARD --------------------------------- */
  return (
    <div className="layout">
      <aside className="sidebar">
        <button className="back-btn" onClick={() => { setView('home'); loadProjects(); }}>← Projects</button>
        <h1>{project?.appName ?? 'TestForge AI'}</h1>
        <p className="muted project-id">{project ? `id: ${project.id.slice(0, 8)}` : 'new project'}</p>
        <div className="progress-track">
          <div className="progress-fill" style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} />
        </div>
        <p className="progress-label">{Math.round(((step + 1) / STEPS.length) * 100)}% complete</p>
        <nav>
          {STEPS.map((s, i) => (
            <button
              key={s}
              className={`step-btn ${i === step ? 'active' : ''} ${i < step ? 'done' : ''}`}
              onClick={() => setStep(i)}
              disabled={!project && i > 0}
            >
              <span className="step-num">{i < step ? '✓' : i + 1}</span>
              <span className="step-label">
                {s}
                {stepStatus(i) && <span className="step-status">{stepStatus(i)}</span>}
              </span>
            </button>
          ))}
        </nav>
        <div className="sidebar-footer">
          <span className="llm-badge">LLM: {llm}</span>
          {project?.pullRequest && (
            <a className="pr-link" href={project.pullRequest.url} target="_blank" rel="noreferrer">
              PR #{project.pullRequest.number} ↗
            </a>
          )}
        </div>
      </aside>

      <main className="content">
        {toasts.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.message}</div>)}
        {busy && <div className="busy-bar"><div className="spinner small" />{busyLabel}</div>}

        {step === 0 && (
          <section>
            <StepHead step={0} />
            <label className="field-label">Application name</label>
            <input
              placeholder="e.g. Checkout Service"
              value={appName}
              onChange={(e) => setAppName(e.target.value)}
            />
            <label className="field-label">Codebase repo URL <span className="muted">(optional — GitHub/GitLab, analyzed by AI for better stories, cases and scripts)</span></label>
            <input
              placeholder="https://github.com/org/repo"
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
            />
            <div className="row" style={{ marginTop: 4 }}>
              <select value={appType} onChange={(e) => setAppType(e.target.value)} aria-label="App type">
                <option value="web">Web UI</option>
                <option value="api">API</option>
                <option value="mobile">Mobile</option>
                <option value="fullstack">Full-stack</option>
              </select>
            </div>
            <label className="field-label">Target app URL <span className="muted">(optional — used as BASE_URL at execution)</span></label>
            <input
              placeholder="https://staging.example.com"
              value={targetUrl}
              onChange={(e) => setTargetUrl(e.target.value)}
            />
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                run(repoUrl.trim() ? 'Creating project & analyzing repository…' : 'Creating project…', async () => {
                  const p = await api.createProject(appName || undefined, targetUrl || undefined);
                  setProject(p);
                  if (repoUrl.trim()) {
                    try {
                      const res = await api.analyzeRepo(p.id, repoUrl.trim(), appType);
                      setProject({ ...p, recommendation: res.recommendation, repo: res.repo as Project['repo'] });
                      setSelectedFramework(res.recommendation?.[0]?.framework ?? '');
                    } catch {
                      toast('Project created, but repo analysis failed — you can retry at the Framework step', 'error');
                    }
                  }
                  await refresh();
                  await next();
                }, 'Project created')
              }
            >
              Create project
            </button>
          </section>
        )}

        {step === 1 && project && (
          <section>
            <StepHead step={1} />
            <div
              className={`upload-zone${dragOver ? ' drag-over' : ''}`}
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                setFile(e.dataTransfer.files?.[0] ?? null);
              }}
            >
              <span className="muted" style={{ fontSize: 13 }}>📄</span>
              <input type="file" accept=".pdf,.docx,.txt,.md" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              <button
                className="primary"
                disabled={!file || busy}
                onClick={() =>
                  run('Uploading PRD…', async () => {
                    await api.uploadPrd(project.id, file!);
                    await refresh();
                    await next();
                  }, 'PRD uploaded')
                }
              >
                Upload file
              </button>
            </div>
            <div className="divider">or</div>
            <label className="field-label">Fetch from URL</label>
            <div className="row">
              <input
                placeholder="https://docs.example.com/prd"
                value={prdUrl}
                onChange={(e) => setPrdUrl(e.target.value)}
              />
              <button
                className="ghost"
                disabled={!prdUrl.trim() || busy}
                onClick={() =>
                  run('Fetching PRD…', async () => {
                    await api.prdFromUrl(project.id, prdUrl.trim());
                    await refresh();
                    await next();
                  }, 'PRD fetched')
                }
              >
                Fetch
              </button>
            </div>
            <label className="field-label">Paste text</label>
            <textarea
              rows={8}
              placeholder="Paste PRD content here… (Ctrl+Enter to save)"
              value={prdText}
              onChange={(e) => setPrdText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && prdText.trim() && !busy) {
                  run('Saving PRD…', async () => {
                    await api.pastePrd(project.id, prdText);
                    await refresh();
                    await next();
                  }, 'PRD saved');
                }
              }}
            />
            <button
              className="primary"
              disabled={!prdText.trim() || busy}
              onClick={() =>
                run('Saving PRD…', async () => {
                  await api.pastePrd(project.id, prdText);
                  await refresh();
                  await next();
                }, 'PRD saved')
              }
            >
              Use pasted text
            </button>
            {project.prd && <p className="ok">✓ PRD loaded: {project.prd.fileName} ({project.prd.charCount} chars)</p>}
          </section>
        )}

        {step === 2 && project && (
          <section>
            <StepHead step={2} />

            <div className="card import-card">
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <h3 style={{ margin: 0 }}>Import from management tool</h3>
                <div className="row" style={{ gap: 6 }}>
                  {([['jira', 'Jira'], ['ado', 'Azure DevOps'], ['linear', 'Linear'], ['github', 'GitHub']] as const).map(([p, label]) => (
                    <span key={p} className={`badge tool-badge ${toolConfigured(p) ? 'tool-on' : 'tool-off'}`} title={toolConfigured(p) ? 'Credentials configured' : 'No credentials — configure on home screen'}>
                      {label} {toolConfigured(p) ? '●' : '○'}
                    </span>
                  ))}
                </div>
              </div>
              <div className="row" style={{ flexWrap: 'wrap', marginTop: 10 }}>
                <select value={importProvider} onChange={(e) => setImportProvider(e.target.value)} aria-label="Import provider">
                  <option value="jira">Jira</option>
                  <option value="ado">Azure DevOps</option>
                  <option value="linear">Linear</option>
                  <option value="github">GitHub Issues</option>
                </select>
                {importProvider === 'github' ? (
                  <input placeholder="owner/repo (e.g. org/repo)" value={importRepo} onChange={(e) => setImportRepo(e.target.value)} style={{ width: 220 }} />
                ) : (
                  <input
                    placeholder={
                      importProvider === 'jira' ? 'JQL — e.g. project = QA AND status = "To Do"'
                      : importProvider === 'ado' ? 'WIQL — optional, defaults to recent work items'
                      : 'Linear filter — optional, e.g. team.name eq \"Engineering\"'
                    }
                    value={importQuery}
                    onChange={(e) => setImportQuery(e.target.value)}
                    style={{ flex: 1, minWidth: 220 }}
                  />
                )}
                <button
                  className="ghost"
                  disabled={busy || (importProvider === 'github' && !importRepo.trim())}
                  onClick={() =>
                    run(`Importing from ${importProvider}…`, async () => {
                      const res = await api.importStories(project.id, {
                        provider: importProvider,
                        query: importQuery.trim() || undefined,
                        repo: importRepo.trim() || undefined,
                        mode: importMode
                      });
                      await refresh();
                      toast(`Imported ${res.count} stories from ${importProvider}`);
                    })
                  }
                >
                  Import stories
                </button>
              </div>
              <div className="row" style={{ marginTop: 10, gap: 14 }}>
                <label className="check">
                  <input type="radio" name="importMode" checked={importMode === 'replace'} onChange={() => setImportMode('replace')} /> Replace existing stories
                </label>
                <label className="check">
                  <input type="radio" name="importMode" checked={importMode === 'append'} onChange={() => setImportMode('append')} /> Append to existing
                </label>
              </div>
              <p className="muted" style={{ fontSize: 12, marginBottom: 0, marginTop: 8 }}>
                Credentials are configured on the home screen under “Management tool credentials”. Imported stories keep their ticket ID and tool badge.
              </p>
            </div>
            {stories.length === 0 ? (
              <>
              <div className="generate-hint">Upload a PRD on the previous step, or import tickets above — then generate stories with AI.</div>
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  run('Generating stories…', async () => {
                    await api.stories(project.id);
                    await refresh();
                  }, 'Stories generated')
                }
              >
                Generate stories
              </button>
              </>
            ) : (
              <>
                <div className="row" style={{ marginBottom: 10, justifyContent: 'space-between' }}>
                  <div className="row" style={{ gap: 6 }}>
                    <span className="muted" style={{ fontSize: 12.5 }}>
                      {stories.length} stories
                      {stories.some((s) => s.source) && <> · {stories.filter((s) => s.source).length} imported</>}
                    </span>
                    {['all', ...[...new Set(stories.map((s) => s.priority).filter(Boolean))] as string[]].map((p) => (
                      <button
                        key={p}
                        className={`ghost filter-chip ${storyFilter === p ? 'active' : ''}`}
                        onClick={() => setStoryFilter(p)}
                        style={{ padding: '4px 11px', fontSize: 12 }}
                      >
                        {p === 'all' ? 'All' : p}
                      </button>
                    ))}
                  </div>
                  <button
                    className="ghost"
                    disabled={busy}
                    onClick={() =>
                      run('Regenerating stories…', async () => {
                        await api.stories(project.id);
                        await refresh();
                      }, 'Stories regenerated')
                    }
                  >
                    ↻ Regenerate from PRD
                  </button>
                </div>
                <div className="card-list">
                {stories
                  .filter((s) => storyFilter === 'all' || s.priority === storyFilter)
                  .map((s, i) => {
                    const caseCount = cases.filter((c) => c.storyId === s.id).length;
                    return (
                      <details className="card story-card" key={s.id ?? i} open={i === 0}>
                        <summary>
                          <strong>{s.id}</strong>
                          {s.source && <span className="badge source-badge">{s.source}</span>}
                          {s.priority && <span className={`badge pri-${(s.priority ?? '').toLowerCase()}`}>{s.priority}</span>}
                          <span className="story-title">{s.title ?? s.story?.slice(0, 70)}</span>
                          {caseCount > 0 && <span className="badge case-count">{caseCount} cases</span>}
                        </summary>
                        <div className="card-body">
                          <p>{s.story}</p>
                          {s.acceptanceCriteria && s.acceptanceCriteria.length > 0 && (
                            <>
                              <h4>Acceptance criteria</h4>
                              <ul>
                                {s.acceptanceCriteria.map((c, j) => <li key={j}>{c}</li>)}
                              </ul>
                            </>
                          )}
                          <div className="row" style={{ marginTop: 10, justifyContent: 'flex-end' }}>
                            <button
                              className="icon-btn"
                              disabled={busy}
                              onClick={() =>
                                run('Updating stories…', async () => {
                                  await api.updateStories(project.id, stories.filter((x) => x.id !== s.id));
                                  await refresh();
                                }, 'Story removed')
                              }
                            >
                              ✕ Remove
                            </button>
                          </div>
                        </div>
                      </details>
                    );
                  })}
                </div>
              </>
            )}
          </section>
        )}

        {step === 3 && project && (
          <section>
            <StepHead step={3} />
            {casesStale && (
              <div className="stale-banner">
                ⚠ Stories changed since these cases were generated — some cases may reference missing stories. Regenerate cases to realign.
              </div>
            )}
            {scenarios.length > 0 && (
              <p className="muted" style={{ marginBottom: 14 }}>
                {scenarios.length} scenarios —{' '}
                {[...new Set(scenarios.map((s) => s.technique).filter(Boolean))].join(', ')}
              </p>
            )}
            {cases.length === 0 ? (
              <>
              <div className="generate-hint">Stories feed this step — generate or import stories first, then expand each into test cases.</div>
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  run('Generating test cases…', async () => {
                    await api.testCases(project.id);
                    await refresh();
                  }, 'Test cases generated')
                }
              >
                Generate test cases
              </button>
              </>
            ) : (
              <>
                <div className="row" style={{ marginBottom: 10 }}>
                  <button
                    className="ghost"
                    disabled={busy}
                    onClick={() =>
                      run('Regenerating test cases…', async () => {
                        await api.testCases(project.id);
                        await refresh();
                      }, 'Test cases regenerated')
                    }
                  >
                    ↻ Regenerate
                  </button>
                </div>
                <div className="card-list">
                {cases.map((tc) => (
                  <details
                    className="card case-card"
                    key={tc.id}
                    open={expandedCase === tc.id}
                    onToggle={(e) => setExpandedCase((e.target as HTMLDetailsElement).open ? tc.id : '')}
                  >
                    <summary>
                      <strong>{tc.id}</strong>
                      {tc.priority && <span className={`badge pri-${(tc.priority ?? '').toLowerCase()}`}>{tc.priority}</span>}
                      {tc.type && <span className="badge">{tc.type}</span>}
                      <span className="story-title">{tc.title}</span>
                      <span className="muted case-meta">{tc.storyId}</span>
                    </summary>
                    <div className="card-body">
                      {tc.preconditions && tc.preconditions.length > 0 && (
                        <>
                          <h4>Preconditions</h4>
                          <ul>{tc.preconditions.map((p, i) => <li key={i}>{p}</li>)}</ul>
                        </>
                      )}
                      {tc.steps && (
                        <>
                          <h4>Steps</h4>
                          <ol>{tc.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
                        </>
                      )}
                      {tc.expectedResults && (
                        <>
                          <h4>Expected results</h4>
                          <ul>{tc.expectedResults.map((r, i) => <li key={i}>{r}</li>)}</ul>
                        </>
                      )}
                    </div>
                  </details>
                ))}
                </div>
              </>
            )}
          </section>
        )}

        {step === 4 && project && (
          <section>
            <StepHead step={4} />
            <div className="form-grid">
              <label className="field-label">Repository URL</label>
              <input
                placeholder="https://github.com/org/repo or https://gitlab.com/group/repo"
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
              />
              <div className="row">
                <select value={appType} onChange={(e) => setAppType(e.target.value)}>
                  <option value="web">Web UI</option>
                  <option value="api">API</option>
                  <option value="mobile">Mobile</option>
                  <option value="fullstack">Full-stack</option>
                </select>
                <button
                  className="primary"
                  disabled={busy || !repoUrl.trim()}
                  onClick={() =>
                    run('Analyzing repository…', async () => {
                      const res = await api.analyzeRepo(project.id, repoUrl.trim(), appType);
                      setProject({ ...project, recommendation: res.recommendation });
                      setSelectedFramework(res.recommendation?.[0]?.framework ?? '');
                      await refresh();
                    }, 'Repository analyzed')
                  }
                >
                  Analyze repo
                </button>
              </div>
              <button
                className="ghost"
                disabled={busy}
                onClick={() =>
                  run('Recommending…', async () => {
                    const res = await api.recommend(project.id, { appType });
                    setProject({ ...project, recommendation: res.recommendation });
                    setSelectedFramework(res.selected ?? '');
                    await refresh();
                  }, 'Recommendation ready')
                }
              >
                Recommend without repo
              </button>
            </div>

            {recommendations.length > 0 && (
              <div className="rec-list">
                {recommendations.map((r) => (
                  <label key={r.framework} className={`rec ${selectedFramework === r.framework ? 'selected' : ''}`}>
                    <input
                      type="radio"
                      name="framework"
                      checked={selectedFramework === r.framework}
                      onChange={() => setSelectedFramework(r.framework)}
                    />
                    <div>
                      <strong>{r.framework}</strong>
                      <span className={`badge score-${r.score > 30 ? 'high' : r.score > 0 ? 'mid' : 'low'}`}>score {r.score}</span>
                      {r.reasons.length > 0 && (
                        <ul>{r.reasons.map((x, i) => <li key={i} className="muted">{x}</li>)}</ul>
                      )}
                    </div>
                  </label>
                ))}
              </div>
            )}

            <h3 style={{ marginTop: 24 }}>Generation options</h3>
            <p className="muted">Override any recommendation — these steer how scripts, patterns and pipelines are generated.</p>
            <div className="form-grid">
              <label className="field-label">Design pattern</label>
              <select value={designPattern} onChange={(e) => setDesignPattern(e.target.value)}>
                <option value="page-object-model">Page Object Model</option>
                <option value="screenplay">Screenplay / Journey</option>
                <option value="linear">Linear / Imperative</option>
              </select>
              <label className="field-label">Language</label>
              <select value={language} onChange={(e) => setLanguage(e.target.value)}>
                <option value="typescript">TypeScript</option>
                <option value="javascript">JavaScript</option>
                <option value="java">Java</option>
                <option value="python">Python</option>
                <option value="csharp">C#</option>
              </select>
              <label className="field-label">CI/CD system</label>
              <select value={ciSystem} onChange={(e) => setCiSystem(e.target.value)}>
                <option value="github-actions">GitHub Actions</option>
                <option value="gitlab-ci">GitLab CI</option>
                <option value="jenkins">Jenkins</option>
              </select>
              <div className="row" style={{ alignItems: 'flex-end' }}>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    run('Saving selection…', async () => {
                      const res = await api.select(project.id, {
                        framework: selectedFramework || project.framework,
                        designPattern,
                        language,
                        ciSystem
                      });
                      setProject({ ...project, selection: res.selection, framework: res.framework ?? project.framework });
                      await refresh();
                      toast('Selection saved — used by script & CI generation');
                    })
                  }
                >
                  Apply selection
                </button>
                {project.selection && (
                  <span className="muted" style={{ fontSize: 12 }}>
                    saved: {project.selection.designPattern?.replace(/-/g, ' ')} · {project.selection.language} · {project.selection.ciSystem}
                  </span>
                )}
              </div>
            </div>
          </section>
        )}

        {step === 5 && project && (
          <section>
            <StepHead step={5}>
              <p className="muted">Framework: <strong>{selectedFramework || project.framework}</strong> · Pattern: <strong>{designPattern.replace(/-/g, ' ')}</strong> · Language: <strong>{language}</strong>. Code follows the detected repo's conventions.</p>
            </StepHead>
            {scriptsStale && (
              <div className="stale-banner">
                ⚠ These scripts were generated with different settings
                {project.scriptsMeta?.framework ? ` (framework: ${project.scriptsMeta.framework}` : ''}
                {project.scriptsMeta?.designPattern ? `, pattern: ${project.scriptsMeta.designPattern.replace(/-/g, ' ')}` : ''}
                {project.scriptsMeta?.language ? `, language: ${project.scriptsMeta.language}` : ''}
                {project.scriptsMeta?.framework ? ')' : ''}.
                Regenerate to apply your current selection — or keep them if your edits should be preserved.
              </div>
            )}
            {(project.scripts?.length ?? 0) === 0 ? (
              <>
              <div className="generate-hint">Pick a framework, pattern and language on the previous step — generation probes the live app first for accurate locators.</div>
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  run(`Generating ${selectedFramework || project.framework} scripts…`, async () => {
                    await api.scripts(project.id, selectedFramework || undefined);
                    await refresh();
                  }, 'Scripts generated')
                }
              >
                Generate scripts
              </button>
              </>
            ) : (
              <>
                <div className="row" style={{ marginBottom: 10 }}>
                  <button
                    className="ghost"
                    disabled={busy}
                    onClick={() =>
                      run(`Regenerating ${selectedFramework || project.framework} scripts…`, async () => {
                        await api.scripts(project.id, selectedFramework || undefined);
                        await refresh();
                      }, 'Scripts regenerated')
                    }
                  >
                    ↻ Regenerate
                  </button>
                </div>
                <div className="file-browser">
                <div className="file-list">
                  {project.scripts!.map((f) => {
                    const fails = failuresFor(f.path);
                    return (
                      <div key={f.path} className={`file-row${fails.length ? ' has-failures' : ''}`}>
                        <button className={openFile === f.path ? 'active' : ''} onClick={() => { setOpenFile(f.path); setEditFile(null); setEditErrors([]); }}>
                          {fails.length > 0 && <span className="fail-dot" title={`${fails.length} failing test(s)`}>●</span>}
                          {f.path}
                        </button>
                        <button
                          className="dl-btn"
                          title="Edit file"
                          onClick={() => { setOpenFile(f.path); setEditFile({ path: f.path, content: f.content }); setEditErrors([]); }}
                        >
                          ✎
                        </button>
                        <button
                          className="dl-btn"
                          title="Download file"
                          onClick={() => {
                            const blob = new Blob([f.content], { type: 'text/plain' });
                            const a = document.createElement('a');
                            a.href = URL.createObjectURL(blob);
                            a.download = f.path.split('/').pop()!;
                            a.click();
                            URL.revokeObjectURL(a.href);
                          }}
                        >
                          ↓
                        </button>
                      </div>
                    );
                  })}
                </div>
                <div className="file-viewer-wrap">
                  {(() => {
                    const current = project.scripts!.find((f) => f.path === openFile) ?? project.scripts![0];
                    const fails = failuresFor(current.path);
                    const editing = editFile?.path === current.path;
                    return (
                      <>
                        <div className="file-viewer-bar">
                          <span className="muted">
                            {current.path}
                            {fails.length > 0 && <span className="fail-badge">{fails.length} failing test(s)</span>}
                          </span>
                          {!editing && (
                            <span className="row" style={{ gap: 6 }}>
                              <button className="dl-btn" onClick={() => { setEditFile({ path: current.path, content: current.content }); setEditErrors([]); }}>✎ Edit</button>
                              <button className="dl-btn" onClick={() => copyText(current.content, 'scripts')}>
                                {copied === 'scripts' ? '✓ Copied' : '⧉ Copy'}
                              </button>
                            </span>
                          )}
                        </div>
                        {fails.length > 0 && !editing && (
                          <div className="fail-panel">
                            {fails.map((f, i) => (
                              <div key={i} className="fail-item">
                                <strong>{f.title}</strong>
                                {f.error && <pre className="fail-error">{f.error.slice(0, 800)}</pre>}
                              </div>
                            ))}
                          </div>
                        )}
                        {editing ? (
                          <>
                            <textarea
                              className="file-editor"
                              value={editFile!.content}
                              onChange={(e) => setEditFile({ ...editFile!, content: e.target.value })}
                              spellCheck={false}
                            />
                            {editErrors.length > 0 && (
                              <div className="fail-panel">
                                {editErrors.map((e, i) => <div key={i} className="fail-error">{e}</div>)}
                              </div>
                            )}
                            <div className="row" style={{ marginTop: 8 }}>
                              <button
                                className="primary"
                                disabled={busy}
                                onClick={() =>
                                  run('Saving file…', async () => {
                                    const res = await api.updateScript(project.id, editFile!.path, editFile!.content);
                                    setEditErrors(res.errors ?? []);
                                    await refresh();
                                    if (res.syntaxOk) {
                                      setEditFile(null);
                                      toast(`Saved ${res.path}`);
                                    } else {
                                      toast('Saved with syntax errors — fix highlighted issues', 'error');
                                    }
                                  })
                                }
                              >
                                Save
                              </button>
                              <button className="ghost" onClick={() => { setEditFile(null); setEditErrors([]); }}>Cancel</button>
                            </div>
                          </>
                        ) : (
                          <pre className="file-view">{current.content}</pre>
                        )}
                      </>
                    );
                  })()}
                </div>
                </div>
              </>
            )}
          </section>
        )}

        {step === 6 && project && (
          <section>
            <StepHead step={6}>
              <p className="muted">
                Configure triggers, notifications, browsers and environment — the generated pipeline file targets the repo's CI system.
                {project.repo?.repoUrl && <> Repo: <code>{project.repo.repoUrl}</code></>}
              </p>
            </StepHead>
            {ciLinks.length > 0 && (
              <div className="row" style={{ marginBottom: 12 }}>
                {ciLinks.map((l) => (
                  <a key={l.href} className="badge" href={l.href} target="_blank" rel="noreferrer" style={{ textDecoration: 'none' }}>
                    {l.label} ↗
                  </a>
                ))}
                <span className="muted" style={{ fontSize: 12 }}>— push the generated file (or PR) to see runs here</span>
              </div>
            )}
            {ciStale && (
              <div className="stale-banner">
                ⚠ Pipeline was generated for <strong>{project.ciMeta?.ciSystem}</strong> but <strong>{ciSystem}</strong> is now selected — regenerate to match.
              </div>
            )}
            <div className="form-grid">
              <label className="field-label">CI system</label>
              <select value={ciSystem} onChange={(e) => setCiSystem(e.target.value)}>
                <option value="github-actions">GitHub Actions</option>
                <option value="gitlab-ci">GitLab CI</option>
                <option value="jenkins">Jenkins</option>
              </select>
              <label className="field-label">Triggers</label>
              <div className="row" style={{ gap: 14 }}>
                <label className="check"><input type="checkbox" checked={trigPush} onChange={(e) => setTrigPush(e.target.checked)} /> push</label>
                <label className="check"><input type="checkbox" checked={trigPr} onChange={(e) => setTrigPr(e.target.checked)} /> pull request</label>
                <label className="check"><input type="checkbox" checked={trigManual} onChange={(e) => setTrigManual(e.target.checked)} /> manual</label>
              </div>
              <label className="field-label">Schedule (cron, optional)</label>
              <input placeholder="e.g. 0 2 * * * — nightly at 02:00" value={scheduleCron} onChange={(e) => setScheduleCron(e.target.value)} />
              <label className="field-label">Browsers (matrix)</label>
              <div className="row" style={{ gap: 14 }}>
                {['chromium', 'firefox', 'webkit'].map((b) => (
                  <label key={b} className="check">
                    <input
                      type="checkbox"
                      checked={browsers.includes(b)}
                      onChange={(e) => setBrowsers((prev) => e.target.checked ? [...prev, b] : prev.filter((x) => x !== b))}
                    /> {b}
                  </label>
                ))}
              </div>
              <label className="field-label">Environment / approval gate</label>
              <input placeholder="e.g. staging — enables protected environments" value={envName} onChange={(e) => setEnvName(e.target.value)} />
              <label className="field-label">Slack webhook (failure alerts)</label>
              <input placeholder="https://hooks.slack.com/services/…" value={slackWebhook} onChange={(e) => setSlackWebhook(e.target.value)} />
              <label className="field-label">Email on failure (Jenkins/GitLab)</label>
              <input placeholder="qa-team@example.com" value={notifyEmail} onChange={(e) => setNotifyEmail(e.target.value)} />
              <div className="row" style={{ alignItems: 'flex-end' }}>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    run('Generating pipeline…', async () => {
                      await api.ci(project.id, ciSystem, selectedFramework || project.framework, {
                        slackWebhook: slackWebhook.trim() || undefined,
                        email: notifyEmail.trim() || undefined,
                        schedule: scheduleCron.trim() || undefined,
                        onPush: trigPush,
                        onPr: trigPr,
                        manual: trigManual,
                        browsers: browsers.length ? browsers : ['chromium'],
                        environment: envName.trim() || undefined
                      });
                      await refresh();
                    }, 'Pipeline generated')
                  }
                >
                  {project.ci?.length ? '↻ Regenerate pipeline' : 'Generate pipeline'}
                </button>
                {(project.ci?.length ?? 0) > 0 && (
                  <span className="muted" style={{ fontSize: 12 }}>
                    {ciSystem} · {project.ciMeta?.at ? `generated ${new Date(project.ciMeta.at).toLocaleString()}` : ''}
                  </span>
                )}
              </div>
            </div>
            {(project.ci?.length ?? 0) > 0 && (
              <div className="file-browser">
                <div className="file-list">
                  {project.ci!.map((f) => (
                    <div key={f.path} className="file-row">
                      <button className={openFile === f.path ? 'active' : ''} onClick={() => setOpenFile(f.path)}>
                        {f.path}
                      </button>
                      <button
                        className="dl-btn"
                        title="Download file"
                        onClick={() => {
                          const blob = new Blob([f.content], { type: 'text/plain' });
                          const a = document.createElement('a');
                          a.href = URL.createObjectURL(blob);
                          a.download = f.path.split('/').pop()!;
                          a.click();
                          URL.revokeObjectURL(a.href);
                        }}
                      >
                        ↓
                      </button>
                    </div>
                  ))}
                </div>
                <div className="file-viewer-wrap">
                  <div className="file-viewer-bar">
                    <span className="muted">{(project.ci!.find((f) => f.path === openFile) ?? project.ci![0]).path}</span>
                    <button
                      className="dl-btn"
                      onClick={() =>
                        copyText(
                          (project.ci!.find((f) => f.path === openFile) ?? project.ci![0]).content,
                          'ci'
                        )
                      }
                    >
                      {copied === 'ci' ? '✓ Copied' : '⧉ Copy'}
                    </button>
                  </div>
                  <pre className="file-view">{(project.ci!.find((f) => f.path === openFile) ?? project.ci![0]).content}</pre>
                </div>
              </div>
            )}
          </section>
        )}

        {step === 7 && project && (
          <section>
            <StepHead step={7}>
              <p className="muted">
                Runs generated specs locally: Playwright &amp; Cypress auto-provision in bundled runners, pytest uses a local venv (requires Python). Selenium/REST Assured/Appium run via the generated CI pipeline.
                {project.targetUrl && <> Target: <code>{project.targetUrl}</code></>}
              </p>
            </StepHead>
            <div className="card" style={{ padding: '12px 18px', marginBottom: 14 }}>
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <span className="muted" style={{ fontSize: 12.5 }}>Artifacts captured on failure:</span>
                <div className="row" style={{ gap: 16 }}>
                  {([
                    ['trace', '🔍 Trace (Playwright viewer)'],
                    ['video', '🎬 Video'],
                    ['screenshot', '🖼️ Screenshot']
                  ] as const).map(([key, label]) => {
                    const eo = project.executionOptions ?? {};
                    const on = eo[key] !== false;
                    return (
                      <label key={key} className="check" style={{ fontSize: 12.5 }}>
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={busy}
                          onChange={async (e) => {
                            const next = { ...eo, [key]: e.target.checked };
                            await api.updateProject(project.id, { executionOptions: next }).catch(() => {});
                            await refresh();
                          }}
                        />
                        {label}
                      </label>
                    );
                  })}
                </div>
              </div>
              <p className="muted" style={{ fontSize: 11.5, margin: '6px 0 0' }}>
                Applies to the next run — disabling reduces disk usage and report size. Traces/videos are Playwright &amp; Cypress only.
              </p>
            </div>
            {!project.execution ? (
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  run('Executing tests — this can take a few minutes…', async () => {
                    await api.execute(project.id);
                    await refresh();
                  }, 'Execution complete')
                }
              >
                Run tests
              </button>
            ) : project.execution.supported === false ? (
              <div className="card"><p className="muted">{project.execution.reason}</p></div>
            ) : (
              <>
                {project.execution.stats && (
                  <div className="stats-grid">
                    <div className="stat ok"><strong>{project.execution.stats.expected}</strong>passed</div>
                    <div className="stat err"><strong>{project.execution.stats.unexpected}</strong>failed</div>
                    <div className="stat"><strong>{project.execution.stats.flaky}</strong>flaky</div>
                    <div className="stat"><strong>{project.execution.stats.skipped}</strong>skipped</div>
                    <div className="stat"><strong>{(project.execution.stats.durationMs / 1000).toFixed(1)}s</strong>duration</div>
                  </div>
                )}
                <p className="muted">
                  {project.execution.filesWritten} spec file(s) staged
                  {project.execution.filesSkipped ? `, ${project.execution.filesSkipped} helper file(s) skipped` : ''}
                  {project.execution.ranAt && ` — ran ${new Date(project.execution.ranAt).toLocaleString()}`}
                </p>
                {project.execution.reason && <p className="error-text">{project.execution.reason}</p>}
                {(project.execution.failures?.length ?? 0) > 0 && (
                  <table>
                    <thead><tr><th>Failed test</th><th>File</th><th>Error</th></tr></thead>
                    <tbody>
                      {project.execution.failures!.map((f, i) => (
                        <tr key={i}>
                          <td>{f.title}</td>
                          <td className="muted">{f.file}</td>
                          <td className="muted">{f.error?.slice(0, 200)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {(project.execution.artifacts?.length ?? 0) > 0 && (
                  <div className="artifacts">
                    <h3>Traces &amp; recordings</h3>
                    <p className="muted" style={{ fontSize: 12, marginTop: -6 }}>
                      Videos play inline. Trace files open in the Playwright Trace Viewer — download and run{' '}
                      <code>npx playwright show-trace &lt;file&gt;.zip</code>
                    </p>
                    <div className="artifact-grid">
                      {project.execution.artifacts!.map((a) => (
                        <div key={a.name} className="artifact-card">
                          <div className="artifact-label">
                            <span className={`badge kind-${a.kind}`}>{a.kind}</span>
                            <span className="muted">{a.label}</span>
                          </div>
                          {a.kind === 'video' ? (
                            <video controls preload="metadata" src={api.artifactUrl(project.id, a.name)} />
                          ) : a.kind === 'screenshot' ? (
                            <a href={api.artifactUrl(project.id, a.name)} target="_blank" rel="noreferrer">
                              <img src={api.artifactUrl(project.id, a.name)} alt={a.label} />
                            </a>
                          ) : (
                            <a className="artifact-trace" href={api.artifactUrl(project.id, a.name)} download>
                              ⬇ {a.name.split('/').pop()}
                            </a>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {(project.execution.failures?.length ?? 0) > 0 && (
                  <>
                    <button
                      className="primary"
                      disabled={busy}
                      onClick={() =>
                        run('AI is fixing failing specs…', async () => {
                          const res = await api.selfHeal(project.id);
                          await refresh();
                          toast(
                            res.mocked
                              ? 'Mock mode — set ANTHROPIC_API_KEY for real self-healing'
                              : res.updated.length
                                ? `Fixed ${res.updated.length} file(s): ${res.updated.join(', ')}`
                                : 'No spec changes suggested'
                          );
                        })
                      }
                    >
                      ✨ AI fix failing specs
                    </button>{' '}
                    <button
                      className="ghost"
                      disabled={busy}
                      onClick={() =>
                        run('Re-running tests…', async () => {
                          await api.execute(project.id);
                          await refresh();
                        }, 'Execution complete')
                      }
                    >
                      Re-run
                    </button>
                  </>
                )}
                {(project.execution.failures?.length ?? 0) === 0 && (
                  <button
                    className="ghost"
                    disabled={busy}
                    onClick={() =>
                      run('Re-running tests…', async () => {
                        await api.execute(project.id);
                        await refresh();
                      }, 'Execution complete')
                    }
                  >
                    Re-run
                  </button>
                )}
              </>
            )}
          </section>
        )}

        {step === STEPS.length - 1 && project && (
          <section>
            <StepHead step={8} />
            <div className="card report-card">
              <div className="report-grid">
                <div><span className="muted">Project</span><strong>{project.appName ?? project.id}</strong></div>
                <div><span className="muted">PRD</span><strong>{project.prd?.fileName} ({project.prd?.charCount} chars)</strong></div>
                <div><span className="muted">Stories</span><strong>{stories.length}</strong></div>
                <div><span className="muted">Test cases</span><strong>{cases.length}</strong></div>
                <div><span className="muted">Framework</span><strong>{selectedFramework || project.framework}</strong></div>
                <div><span className="muted">Files</span><strong>{files.length}</strong></div>
                {project.execution?.stats && (
                  <div><span className="muted">Last run</span><strong>{project.execution.stats.expected}✓ {project.execution.stats.unexpected}✗</strong></div>
                )}
                {project.pullRequest && (
                  <div><span className="muted">PR</span><strong><a href={project.pullRequest.url} target="_blank" rel="noreferrer">#{project.pullRequest.number}</a></strong></div>
                )}
              </div>
            </div>
            <div className="row" style={{ marginBottom: 12, alignItems: 'center', gap: 10 }}>
              <span className="muted" style={{ fontSize: 13 }}>Reports:</span>
              {(['html', 'json', 'junit', 'csv', 'md'] as const).map((f) => (
                <a key={f} className="badge" href={api.reportUrl(project.id, f)} target="_blank" rel="noreferrer" style={{ textDecoration: 'none' }}>
                  {f === 'md' ? 'markdown' : f === 'junit' ? 'junit xml' : f}
                </a>
              ))}
              <a className="badge" href={api.allureUrl(project.id)} style={{ textDecoration: 'none' }} title="Download allure-results ZIP — unzip then run: npx allure generate allure-results -o report">
                allure.zip ⬇
              </a>
              <a href={api.downloadUrl(project.id)}>
                <button className="ghost" type="button">⬇ Download project (.zip)</button>
              </a>
              <span className="muted" style={{ fontSize: 12 }}>
                Allure: unzip <code>allure-results/</code> and run <code>npx allure generate allure-results -o report</code> — or use the Allure CI plugin.
              </span>
            </div>
            <div className="action-row">
              <a href={api.reportUrl(project.id)} target="_blank" rel="noreferrer">
                <button className="ghost" type="button">Open HTML report ↗</button>
              </a>
              {!project.pullRequest && (project.scripts?.length ?? 0) > 0 && (
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() =>
                    run('Creating pull request…', async () => {
                      await api.createPR(project.id, project.repo?.repoUrl);
                      await refresh();
                    }, 'Pull request created')
                  }
                >
                  Create pull request
                </button>
              )}
              <button
                className="ghost"
                onClick={() =>
                  run('Exporting…', async () => {
                    const exp = await api.exportFiles(project.id);
                    const blob = new Blob([JSON.stringify(exp, null, 2)], { type: 'application/json' });
                    const a = document.createElement('a');
                    a.href = URL.createObjectURL(blob);
                    a.download = `${exp.appName ?? exp.projectId}-generated-tests.json`;
                    a.click();
                    URL.revokeObjectURL(a.href);
                    toast('Artifacts exported');
                  })
                }
              >
                Export artifacts
              </button>
            </div>
            <h3>Traceability</h3>
            <table>
              <thead><tr><th>Story</th><th>Test cases</th></tr></thead>
              <tbody>
                {stories.map((s) => (
                  <tr key={s.id}>
                    <td>{s.id} — {s.title ?? s.story?.slice(0, 60)}</td>
                    <td>{cases.filter((c) => c.storyId === s.id).length}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        <div className="nav-buttons">
          <button className="ghost" disabled={step === 0 || busy} onClick={() => setStep((s) => s - 1)}>← Back</button>
          <div className="step-indicator muted">Step {step + 1} of {STEPS.length}</div>
          {step < STEPS.length - 1 && (
            <button className="primary" disabled={!canNext || busy} onClick={() => setStep((s) => s + 1)}>Next →</button>
          )}
        </div>
      </main>
    </div>
  );

  async function next() {
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  }
}
