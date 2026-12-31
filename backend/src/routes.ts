import { Router } from 'express';
import multer from 'multer';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import {
  createProject,
  deleteProject,
  getProject,
  listProjects,
  save,
  storiesKey,
  casesKey
} from './lib/store.js';
import type { Project } from './lib/store.js';
import { extractPrdText, fetchPrdFromUrl } from './lib/prd.js';
import { analyzeRepo, type RepoAnalysis } from './lib/repo.js';
import { analyzeGitlabRepo } from './lib/gitlab.js';
import { createPullRequest } from './lib/pr.js';
import { renderReport } from './lib/report.js';
import { recommendFrameworks, type RecommendationInput } from './lib/recommend.js';
import { generateStories, generateTestCases, generateScripts, generateCi, checkSyntax } from './lib/generate.js';
import { executeProject } from './lib/execute.js';
import { healFailures } from './lib/selfheal.js';
import { reportJson, reportJunit, reportCsv, reportMarkdown, allureResults } from './lib/reports.js';
import { allureReportFile, renderMochawesomeReport } from './lib/webreports.js';
import { buildZip } from './lib/zip.js';
import { activeProvider, providerKeySet, readSettings, saveSettings } from './lib/settings.js';
import { importStories, PROVIDERS, type StoryProvider, type ToolCredentials } from './lib/integrations.js';
import { resetClient } from './lib/llm.js';
import { config } from './config.js';
import {
  asHttpUrl,
  asOneOf,
  asTrimmedString,
  asyncHandler,
  badRequest,
  notFound
} from './lib/http.js';
import type { Request, Response } from 'express';

export const router = Router();
const upload = multer({
  dest: path.join(os.tmpdir(), 'qa-platform-uploads'),
  limits: { fileSize: 20 * 1024 * 1024, files: 1 }
});

function projectOr404(req: Request, res: Response): Project | null {
  const project = getProject(req.params.id);
  if (!project) {
    notFound(res, 'Project not found');
    return null;
  }
  return project;
}

router.post(
  '/projects',
  asyncHandler(async (req, res) => {
    const project = createProject();
    project.appName = asTrimmedString(req.body?.appName, 200);
    const targetUrl = asHttpUrl(req.body?.targetUrl);
    if (req.body?.targetUrl && !targetUrl) {
      badRequest(res, 'targetUrl must be a valid http(s) URL');
      return;
    }
    project.targetUrl = targetUrl;
    save(project);
    res.status(201).json(project);
  })
);

const TOOL_SECRET_KEYS = new Set(['jiraToken', 'adoPat', 'linearKey', 'githubToken']);

router.get('/settings', (_req, res) => {
  const tools = readSettings().tools ?? {};
  // Mask secrets — the UI only needs to know whether each is configured.
  const maskedTools = Object.fromEntries(
    Object.entries(tools).map(([k, v]) => [k, TOOL_SECRET_KEYS.has(k) ? (v ? '•••set•••' : '') : v])
  );
  res.json({
    provider: activeProvider(),
    anthropicKeySet: providerKeySet('anthropic'),
    openaiKeySet: providerKeySet('openai'),
    providers: PROVIDERS,
    tools: maskedTools
  });
});

router.post('/settings', (req, res) => {
  const provider = ['anthropic', 'openai', 'custom', 'gemini'].includes(req.body?.provider) ? req.body.provider : undefined;
  const patch: Record<string, unknown> = {};
  if (provider) patch.llmProvider = provider;
  const key = asTrimmedString(req.body?.apiKey, 500);
  const baseUrl = asHttpUrl(req.body?.baseUrl);
  const model = asTrimmedString(req.body?.model, 100);
  if (provider === 'gemini') {
    if (key) patch.geminiApiKey = key;
    if (model) patch.geminiModel = model;
  } else if (provider === 'custom') {
    if (baseUrl) patch.customBaseUrl = baseUrl;
    if (model) patch.customModel = model;
    if (key) patch.customApiKey = key;
  } else if (key && provider) {
    patch[provider === 'openai' ? 'openaiApiKey' : 'anthropicApiKey'] = key;
  }
  if (req.body?.tools && typeof req.body.tools === 'object') {
    const current = readSettings().tools ?? {};
    const incoming = req.body.tools as Record<string, unknown>;
    const merged: Record<string, string> = { ...current } as Record<string, string>;
    for (const [k, v] of Object.entries(incoming)) {
      const s = asTrimmedString(v, 500);
      // '•••set•••' means "keep existing" — never overwrite a secret with the mask.
      if (s === '•••set•••') continue;
      if (s !== undefined) merged[k] = s;
      else if (incoming[k] === '' || incoming[k] === null) delete merged[k];
    }
    patch.tools = merged;
  }
  saveSettings(patch as Parameters<typeof saveSettings>[0]);
  resetClient();
  const active = provider ?? activeProvider();
  res.json({ ok: true, provider: active, keySet: providerKeySet(active) });
});

router.get('/projects', (_req, res) => {
  res.json(
    listProjects().map((p) => ({
      id: p.id,
      appName: p.appName,
      targetUrl: p.targetUrl,
      createdAt: p.createdAt,
      framework: p.framework,
      prdFile: p.prd?.fileName,
      stories: Array.isArray(p.stories) ? p.stories.length : 0,
      testCases: (p.testCases as { testCases?: unknown[] })?.testCases?.length ?? 0,
      hasScripts: (p.scripts?.length ?? 0) > 0,
      hasCi: (p.ci?.length ?? 0) > 0,
      executed: Boolean(p.execution?.stats),
      pullRequest: p.pullRequest?.url
    }))
  );
});

router.get(
  '/projects/:id',
  asyncHandler(async (req, res) => {
    const project = projectOr404(req, res);
    if (project) res.json(project);
  })
);

router.delete(
  '/projects/:id',
  asyncHandler(async (req, res) => {
    const project = projectOr404(req, res);
    if (!project) return;
    deleteProject(project.id);
    res.json({ ok: true });
  })
);

router.get('/projects/:id/export', (req, res) => {
  const project = projectOr404(req, res);
  if (!project) return;
  const files = [
    ...(project.scripts ?? []),
    ...(project.ci ?? []),
    { path: 'test-cases.json', content: JSON.stringify(project.testCases ?? {}, null, 2) },
    { path: 'user-stories.json', content: JSON.stringify(project.stories ?? [], null, 2) }
  ];
  res.json({ projectId: project.id, appName: project.appName, files });
});

router.post(
  '/projects/:id/prd',
  upload.single('file'),
  asyncHandler(async (req, res) => {
    const project = projectOr404(req, res);
    if (!project) return;
    try {
      if (req.file) {
        const text = await extractPrdText(req.file.path, req.file.originalname);
        project.prd = { fileName: req.file.originalname, text, charCount: text.length };
        await fs.rm(req.file.path, { force: true });
      } else {
        const url = asHttpUrl(req.body?.url);
        if (url) {
          const text = await fetchPrdFromUrl(url);
          project.prd = { fileName: url, text, charCount: text.length };
        } else {
          const text = asTrimmedString(req.body?.text, 60_000);
          if (!text) {
            badRequest(res, 'Provide a file upload, { text } or { url }');
            return;
          }
          project.prd = { fileName: 'pasted-text', text, charCount: text.length };
        }
      }
      save(project);
      res.json({ ok: true, charCount: project.prd.charCount });
    } catch (error) {
      res.status(422).json({ error: error instanceof Error ? error.message : String(error) });
    }
  })
);

router.post(
  '/projects/:id/import-stories',
  asyncHandler(async (req, res) => {
    const project = projectOr404(req, res);
    if (!project) return;
    const provider = asTrimmedString(req.body?.provider, 20) as StoryProvider | undefined;
    if (!provider || !PROVIDERS.includes(provider)) {
      badRequest(res, `provider must be one of: ${PROVIDERS.join(', ')}`);
      return;
    }
    try {
      const creds = req.body?.credentials && typeof req.body.credentials === 'object'
        ? (req.body.credentials as ToolCredentials)
        : undefined;
      const stories = await importStories(provider, {
        query: asTrimmedString(req.body?.query, 2000),
        repo: asTrimmedString(req.body?.repo, 300)
      }, creds);
      const mode = asTrimmedString(req.body?.mode, 10);
      const existing = Array.isArray(project.stories) ? (project.stories as unknown[]) : [];
      project.stories = mode === 'append' ? [...existing, ...stories] : stories;
      save(project);
      res.json({ count: stories.length, total: (project.stories as unknown[]).length, stories });
    } catch (error) {
      res.status(422).json({ error: error instanceof Error ? error.message : String(error) });
    }
  })
);

router.post(
  '/projects/:id/stories',
  asyncHandler(async (req, res) => {
    const project = projectOr404(req, res);
    if (!project) return;
    try {
      project.stories = await generateStories(project);
      save(project);
      res.json({ stories: project.stories });
    } catch (error) {
      res.status(422).json({ error: error instanceof Error ? error.message : String(error) });
    }
  })
);

router.put(
  '/projects/:id/stories',
  asyncHandler(async (req, res) => {
    const project = projectOr404(req, res);
    if (!project) return;
    const stories = req.body?.stories;
    if (!Array.isArray(stories)) {
      badRequest(res, 'Body must be { stories: [...] }');
      return;
    }
    project.stories = stories;
    save(project);
    res.json({ ok: true, count: stories.length });
  })
);

router.post(
  '/projects/:id/test-cases',
  asyncHandler(async (req, res) => {
    const project = projectOr404(req, res);
    if (!project) return;
    try {
      project.testCases = await generateTestCases(project);
      project.casesMeta = { storiesKey: storiesKey(project.stories), at: new Date().toISOString() };
      save(project);
      res.json({ testCases: project.testCases });
    } catch (error) {
      res.status(422).json({ error: error instanceof Error ? error.message : String(error) });
    }
  })
);

router.post(
  '/projects/:id/repo',
  asyncHandler(async (req, res) => {
    const project = projectOr404(req, res);
    if (!project) return;
    const repoUrl = asHttpUrl(req.body?.repoUrl);
    if (!repoUrl) {
      badRequest(res, 'repoUrl must be a valid GitHub or GitLab URL');
      return;
    }
    try {
      const repo = /gitlab\.com/i.test(repoUrl)
        ? await analyzeGitlabRepo(repoUrl, config.gitlabToken)
        : await analyzeRepo(repoUrl);
      const input = {
        appType: asOneOf(req.body?.appType, ['web', 'api', 'mobile', 'fullstack'] as const),
        teamLanguage: asOneOf(req.body?.teamLanguage, ['typescript', 'javascript', 'java', 'python', 'csharp', 'other'] as const),
        repo
      };
      const recommendation = recommendFrameworks(input);
      project.repo = repo;
      project.recommendation = recommendation;
      project.framework = recommendation[0]?.framework;
      const targetUrl = asHttpUrl(req.body?.targetUrl);
      if (targetUrl) project.targetUrl = targetUrl;
      save(project);
      res.json({ repo, recommendation });
    } catch (error) {
      res.status(422).json({ error: error instanceof Error ? error.message : String(error) });
    }
  })
);

router.post(
  '/projects/:id/recommend',
  asyncHandler(async (req, res) => {
    const project = projectOr404(req, res);
    if (!project) return;
    const input: RecommendationInput = {
      appType: asOneOf(req.body?.appType, ['web', 'api', 'mobile', 'fullstack'] as const),
      teamLanguage: asOneOf(req.body?.teamLanguage, ['typescript', 'javascript', 'java', 'python', 'csharp', 'other'] as const),
      repo: project.repo as RepoAnalysis | undefined
    };
    const recommendation = recommendFrameworks(input);
    project.recommendation = recommendation;
    project.framework = asTrimmedString(req.body?.framework, 50) ?? recommendation[0]?.framework;
    const targetUrl = asHttpUrl(req.body?.targetUrl);
    if (targetUrl) project.targetUrl = targetUrl;
    save(project);
    res.json({ recommendation, selected: project.framework });
  })
);

router.post(
  '/projects/:id/select',
  asyncHandler(async (req, res) => {
    const project = projectOr404(req, res);
    if (!project) return;
    project.selection = {
      ...project.selection,
      framework: asTrimmedString(req.body?.framework, 50) ?? project.selection?.framework,
      designPattern: asOneOf(req.body?.designPattern, ['page-object-model', 'screenplay', 'linear'] as const) ?? project.selection?.designPattern,
      language: asOneOf(req.body?.language, ['typescript', 'javascript', 'java', 'python', 'csharp'] as const) ?? project.selection?.language,
      ciSystem: asTrimmedString(req.body?.ciSystem, 50) ?? project.selection?.ciSystem
    };
    if (project.selection.framework) project.framework = project.selection.framework;
    save(project);
    res.json({ selection: project.selection, framework: project.framework });
  })
);

router.put(
  '/projects/:id/scripts',
  asyncHandler(async (req, res) => {
    const project = projectOr404(req, res);
    if (!project) return;
    const filePath = asTrimmedString(req.body?.path, 500);
    const content = req.body?.content;
    if (!filePath || typeof content !== 'string') {
      badRequest(res, 'Provide { path, content }');
      return;
    }
    const file = (project.scripts ?? []).find((f) => f.path === filePath);
    if (!file) {
      notFound(res, `No generated file at ${filePath}`);
      return;
    }
    file.content = content;
    const check = checkSyntax(file);
    save(project);
    res.json({ ok: true, path: filePath, syntaxOk: check.ok, errors: check.errors });
  })
);

router.post(
  '/projects/:id/scripts',
  asyncHandler(async (req, res) => {
    const project = projectOr404(req, res);
    if (!project) return;
    const framework = asTrimmedString(req.body?.framework, 50) ?? project.framework;
    if (!framework) {
      badRequest(res, 'No framework selected — call /recommend or /repo first');
      return;
    }
    try {
      project.framework = framework;
      project.scripts = await generateScripts(project, framework, project.repo as never);
      project.scriptsMeta = {
        framework,
        designPattern: project.selection?.designPattern,
        language: project.selection?.language,
        casesKey: casesKey(project.testCases),
        at: new Date().toISOString()
      };
      save(project);
      res.json({ framework, files: project.scripts });
    } catch (error) {
      res.status(422).json({ error: error instanceof Error ? error.message : String(error) });
    }
  })
);

router.post('/projects/:id/ci', (req, res) => {
  const project = projectOr404(req, res);
  if (!project) return;
  // Default to the user's selection, then the repo's detected CI system.
  const detected = ((project.repo as RepoAnalysis | undefined)?.signals?.ciSystems ?? [])[0];
  const ciMap: Record<string, string> = {
    'github actions': 'github-actions', 'github-actions': 'github-actions',
    'gitlab ci': 'gitlab-ci', 'gitlab-ci': 'gitlab-ci',
    jenkins: 'jenkins'
  };
  const ciSystem =
    asTrimmedString(req.body?.ciSystem, 50) ??
    project.selection?.ciSystem ??
    (detected ? ciMap[detected.split(':')[0].toLowerCase()] ?? ciMap[detected.toLowerCase()] ?? 'github-actions' : 'github-actions');
  const framework = asTrimmedString(req.body?.framework, 50) ?? project.framework ?? 'Playwright';
  const opts = {
    slackWebhook: asHttpUrl(req.body?.slackWebhook) ?? undefined,
    email: asTrimmedString(req.body?.email, 300) ?? undefined,
    schedule: asTrimmedString(req.body?.schedule, 60) ?? undefined,
    onPush: req.body?.onPush !== false,
    onPr: req.body?.onPr !== false,
    manual: req.body?.manual !== false,
    browsers: Array.isArray(req.body?.browsers) ? req.body.browsers.filter((b: unknown) => typeof b === 'string') : undefined,
    environment: asTrimmedString(req.body?.environment, 100) ?? undefined
  };
  project.ci = generateCi(project, ciSystem, framework, opts);
  project.ciMeta = { ciSystem, at: new Date().toISOString() };
  if (!project.selection?.ciSystem) project.selection = { ...project.selection, ciSystem };
  save(project);
  res.json({ files: project.ci, ciSystem });
});

router.post(
  '/projects/:id/pr',
  asyncHandler(async (req, res) => {
    const project = projectOr404(req, res);
    if (!project) return;
    const repo = project.repo as RepoAnalysis | undefined;
    const repoUrl = asHttpUrl(req.body?.repoUrl) ?? repo?.repoUrl;
    if (!repoUrl) {
      badRequest(res, 'repoUrl required (or analyze a repo first)');
      return;
    }
    try {
      project.pullRequest = await createPullRequest(project, repoUrl);
      save(project);
      res.json(project.pullRequest);
    } catch (error) {
      res.status(422).json({ error: error instanceof Error ? error.message : String(error) });
    }
  })
);

router.patch(
  '/projects/:id',
  asyncHandler(async (req, res) => {
    const project = projectOr404(req, res);
    if (!project) return;
    const appName = asTrimmedString(req.body?.appName, 200);
    if (appName !== undefined) project.appName = appName;
    const targetUrl = asHttpUrl(req.body?.targetUrl);
    if (req.body?.targetUrl !== undefined) {
      if (req.body.targetUrl && !targetUrl) {
        badRequest(res, 'targetUrl must be a valid http(s) URL');
        return;
      }
      project.targetUrl = targetUrl;
    }
    const eo = req.body?.executionOptions;
    if (eo && typeof eo === 'object') {
      const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined);
      project.executionOptions = {
        trace: bool(eo.trace) ?? project.executionOptions?.trace,
        video: bool(eo.video) ?? project.executionOptions?.video,
        screenshot: bool(eo.screenshot) ?? project.executionOptions?.screenshot
      };
    }
    save(project);
    res.json(project);
  })
);

router.post(
  '/projects/:id/self-heal',
  asyncHandler(async (req, res) => {
    const project = projectOr404(req, res);
    if (!project) return;
    if (!(project.execution?.failures?.length)) {
      badRequest(res, 'No execution failures to heal — run tests first');
      return;
    }
    try {
      const result = await healFailures(project);
      save(project);
      res.json(result);
    } catch (error) {
      res.status(422).json({ error: error instanceof Error ? error.message : String(error) });
    }
  })
);

function sendZip(res: Response, project: Project, zip: Buffer, suffix: string) {
  const name = `${(project.appName ?? project.id).replace(/[^\w-]+/g, '-').toLowerCase()}-${suffix}.zip`;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send(zip);
}

router.get('/projects/:id/allure', (req, res) => {
  const project = projectOr404(req, res);
  if (!project) return;
  res.redirect(`/api/projects/${encodeURIComponent(project.id)}/allure/report/`);
});

async function serveAllureReportFile(req: Request, res: Response, fileName: string) {
  const project = projectOr404(req, res);
  if (!project) return;
  const filePath = await allureReportFile(project, fileName);
  const isFile = await fs.stat(filePath).then((stat) => stat.isFile()).catch(() => false);
  if (!isFile) {
    notFound(res, 'Allure report file not found');
    return;
  }
  res.sendFile(filePath);
}

router.get('/projects/:id/allure/report/', asyncHandler(async (req, res) => {
  await serveAllureReportFile(req, res, 'index.html');
}));

router.get('/projects/:id/allure/report/*', asyncHandler(async (req, res) => {
  const fileName = asTrimmedString(req.params[0], 1000);
  if (!fileName) {
    badRequest(res, 'Allure report asset path required');
    return;
  }
  await serveAllureReportFile(req, res, fileName);
}));

router.get('/projects/:id/report', asyncHandler(async (req, res) => {
  const project = projectOr404(req, res);
  if (!project) return;
  const format = asTrimmedString(req.query.format, 20) ?? 'html';
  switch (format) {
    case 'json':
      return res.type('application/json').send(reportJson(project));
    case 'junit':
      return res.type('application/xml').send(reportJunit(project));
    case 'allure':
      return res.redirect(`/api/projects/${encodeURIComponent(project.id)}/allure`);
    case 'mochawesome':
      return res.type('html').send(await renderMochawesomeReport(project));
    case 'csv':
      return res.type('text/csv').send(reportCsv(project));
    case 'md':
    case 'markdown':
      return res.type('text/markdown').send(reportMarkdown(project));
    default:
      return res.type('html').send(renderReport(project));
  }
}));

router.get('/projects/:id/download', (req, res) => {
  const project = projectOr404(req, res);
  if (!project) return;
  const entries: Array<{ name: string; content: string | Buffer }> = [
    ...(project.scripts ?? []),
    ...(project.ci ?? [])
  ].map((f) => ({ name: f.path, content: f.content }));
  entries.push(
    { name: 'reports/summary.json', content: reportJson(project) },
    { name: 'reports/junit.xml', content: reportJunit(project) },
    { name: 'reports/test-cases.csv', content: reportCsv(project) },
    { name: 'reports/report.md', content: reportMarkdown(project) },
    { name: 'test-cases.json', content: JSON.stringify(project.testCases ?? {}, null, 2) },
    { name: 'user-stories.json', content: JSON.stringify(project.stories ?? [], null, 2) }
  );
  // Allure results + matched failure artifacts so the ZIP is report-ready.
  const allure = allureResults(project);
  entries.push(...allure.files.map((f) => ({ name: f.name, content: f.content })));
  const artBase = path.resolve(process.cwd(), 'data', 'artifacts', project.id);
  for (const a of allure.attachments) {
    const p = path.resolve(artBase, a.artifact);
    if (p.startsWith(artBase + path.sep) && fsSync.existsSync(p)) {
      entries.push({ name: `allure-results/${a.source}`, content: fsSync.readFileSync(p) });
    }
  }
  const safe = entries.filter((f) => f.name && !f.name.includes('..'));
  sendZip(res, project, buildZip(safe), 'tests');
});

router.get('/projects/:id/artifact', (req, res) => {
  const project = projectOr404(req, res);
  if (!project) return;
  const name = asTrimmedString(req.query.name, 500);
  if (!name) {
    badRequest(res, 'name query param required');
    return;
  }
  const base = path.resolve(process.cwd(), 'data', 'artifacts', project.id);
  const file = path.resolve(base, name);
  if (file !== base && !file.startsWith(base + path.sep)) {
    badRequest(res, 'invalid artifact path');
    return;
  }
  const ext = path.extname(file).toLowerCase();
  const types: Record<string, string> = {
    '.zip': 'application/zip', '.webm': 'video/webm', '.mp4': 'video/mp4',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg'
  };
  res.type(types[ext] ?? 'application/octet-stream');
  res.sendFile(file, (err) => { if (err && !res.headersSent) notFound(res, 'Artifact not found'); });
});

router.post(
  '/projects/:id/execute',
  asyncHandler(async (req, res) => {
    const project = projectOr404(req, res);
    if (!project) return;
    try {
      project.execution = await executeProject(project);
      save(project);
      res.json(project.execution);
    } catch (error) {
      res.status(422).json({ error: error instanceof Error ? error.message : String(error) });
    }
  })
);

