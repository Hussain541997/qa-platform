import { Router } from 'express';
import multer from 'multer';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createProject, getProject, listProjects, persist } from './lib/store.js';
import { extractPrdText, fetchPrdFromUrl } from './lib/prd.js';
import { analyzeRepo, type RepoAnalysis } from './lib/repo.js';
import { analyzeGitlabRepo } from './lib/gitlab.js';
import { createPullRequest } from './lib/pr.js';
import { renderReport } from './lib/report.js';
import { recommendFrameworks, type RecommendationInput } from './lib/recommend.js';
import { generateStories, generateTestCases, generateScripts, generateCi } from './lib/generate.js';
import { executeProject } from './lib/execute.js';
import { config, llmEnabled } from './config.js';

export const router = Router();
const upload = multer({ dest: path.join(os.tmpdir(), 'qa-platform-uploads') });

router.get('/health', (_req, res) => {
  res.json({ ok: true, llm: llmEnabled ? 'claude' : 'mock (set ANTHROPIC_API_KEY)' });
});

router.post('/projects', (req, res) => {
  const project = createProject();
  project.appName = typeof req.body?.appName === 'string' ? req.body.appName : undefined;
  project.targetUrl = typeof req.body?.targetUrl === 'string' ? req.body.targetUrl : undefined;
  persist();
  res.status(201).json(project);
});

function projectOr404(req: import('express').Request, res: import('express').Response) {
  const project = getProject(req.params.id);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return null;
  }
  return project;
}

router.get('/projects', (_req, res) => {
  res.json(listProjects().map((p) => ({
    id: p.id,
    appName: p.appName,
    createdAt: p.createdAt,
    framework: p.framework,
    prdFile: p.prd?.fileName,
    stories: Array.isArray(p.stories) ? p.stories.length : 0,
    testCases: (p.testCases as { testCases?: unknown[] })?.testCases?.length ?? 0,
    hasScripts: (p.scripts?.length ?? 0) > 0,
    hasCi: (p.ci?.length ?? 0) > 0,
    executed: Boolean(p.execution?.stats),
    pullRequest: p.pullRequest?.url
  })));
});

router.get('/projects/:id', (req, res) => {
  const project = projectOr404(req, res);
  if (project) res.json(project);
});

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

router.post('/projects/:id/prd', upload.single('file'), async (req, res) => {
  const project = projectOr404(req, res);
  if (!project) return;
  try {
    if (req.file) {
      const text = await extractPrdText(req.file.path, req.file.originalname);
      project.prd = { fileName: req.file.originalname, text, charCount: text.length };
      await fs.rm(req.file.path, { force: true });
    } else if (typeof req.body?.url === 'string' && req.body.url.trim()) {
      const text = await fetchPrdFromUrl(req.body.url.trim());
      project.prd = { fileName: req.body.url.trim(), text, charCount: text.length };
    } else if (typeof req.body?.text === 'string' && req.body.text.trim()) {
      const text = req.body.text.trim().slice(0, 60_000);
      project.prd = { fileName: 'pasted-text', text, charCount: text.length };
    } else {
      res.status(400).json({ error: 'Provide a file upload, { text } or { url }' });
      return;
    }
    persist();
    res.json({ ok: true, charCount: project.prd.charCount });
  } catch (error) {
    res.status(422).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

router.post('/projects/:id/stories', async (req, res) => {
  const project = projectOr404(req, res);
  if (!project) return;
  try {
    project.stories = await generateStories(project);
    persist();
    res.json({ stories: project.stories });
  } catch (error) {
    res.status(422).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

router.post('/projects/:id/test-cases', async (req, res) => {
  const project = projectOr404(req, res);
  if (!project) return;
  try {
    project.testCases = await generateTestCases(project);
    persist();
    res.json({ testCases: project.testCases });
  } catch (error) {
    res.status(422).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

router.post('/projects/:id/repo', async (req, res) => {
  const project = projectOr404(req, res);
  if (!project) return;
  const repoUrl = typeof req.body?.repoUrl === 'string' ? req.body.repoUrl.trim() : '';
  if (!repoUrl) {
    res.status(400).json({ error: 'repoUrl is required' });
    return;
  }
  try {
    const repo = /gitlab\.com/i.test(repoUrl)
      ? await analyzeGitlabRepo(repoUrl, config.gitlabToken)
      : await analyzeRepo(repoUrl);
    const input = {
      appType: req.body?.appType,
      teamLanguage: req.body?.teamLanguage,
      repo
    };
    const recommendation = recommendFrameworks(input);
    project.repo = repo;
    project.recommendation = recommendation;
    project.framework = recommendation[0]?.framework;
    if (typeof req.body?.targetUrl === 'string' && req.body.targetUrl) project.targetUrl = req.body.targetUrl;
    persist();
    res.json({ repo, recommendation });
  } catch (error) {
    res.status(422).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

router.post('/projects/:id/recommend', async (req, res) => {
  const project = projectOr404(req, res);
  if (!project) return;
  const input: RecommendationInput = {
    appType: req.body?.appType,
    teamLanguage: req.body?.teamLanguage,
    repo: project.repo as RepoAnalysis | undefined
  };
  const recommendation = recommendFrameworks(input);
  project.recommendation = recommendation;
  project.framework = req.body?.framework ?? recommendation[0]?.framework;
  if (typeof req.body?.targetUrl === 'string' && req.body.targetUrl) project.targetUrl = req.body.targetUrl;
  persist();
  res.json({ recommendation, selected: project.framework });
});

router.post('/projects/:id/scripts', async (req, res) => {
  const project = projectOr404(req, res);
  if (!project) return;
  const framework = typeof req.body?.framework === 'string' ? req.body.framework : project.framework;
  if (!framework) {
    res.status(400).json({ error: 'No framework selected — call /recommend or /repo first' });
    return;
  }
  try {
    project.framework = framework;
    project.scripts = await generateScripts(project, framework, project.repo as never);
    persist();
    res.json({ framework, files: project.scripts });
  } catch (error) {
    res.status(422).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

router.post('/projects/:id/ci', (req, res) => {
  const project = projectOr404(req, res);
  if (!project) return;
  const ciSystem = typeof req.body?.ciSystem === 'string' ? req.body.ciSystem : 'github-actions';
  const framework = typeof req.body?.framework === 'string' ? req.body.framework : project.framework ?? 'Playwright';
  project.ci = generateCi(project, ciSystem, framework);
  persist();
  res.json({ files: project.ci });
});

router.post('/projects/:id/pr', async (req, res) => {
  const project = projectOr404(req, res);
  if (!project) return;
  const repo = project.repo as RepoAnalysis | undefined;
  const repoUrl = typeof req.body?.repoUrl === 'string' ? req.body.repoUrl : repo?.repoUrl;
  if (!repoUrl) {
    res.status(400).json({ error: 'repoUrl required (or analyze a repo first)' });
    return;
  }
  try {
    project.pullRequest = await createPullRequest(project, repoUrl);
    persist();
    res.json(project.pullRequest);
  } catch (error) {
    res.status(422).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

router.get('/projects/:id/report', (req, res) => {
  const project = projectOr404(req, res);
  if (!project) return;
  res.type('html').send(renderReport(project));
});

router.post('/projects/:id/execute', async (req, res) => {
  const project = projectOr404(req, res);
  if (!project) return;
  try {
    project.execution = await executeProject(project);
    persist();
    res.json(project.execution);
  } catch (error) {
    res.status(422).json({ error: error instanceof Error ? error.message : String(error) });
  }
});
