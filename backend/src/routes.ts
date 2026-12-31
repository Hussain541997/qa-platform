import { Router } from 'express';
import multer from 'multer';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import {
  createProject,
  deleteProject,
  getProject,
  listProjects,
  save
} from './lib/store.js';
import type { Project } from './lib/store.js';
import { extractPrdText, fetchPrdFromUrl } from './lib/prd.js';
import { analyzeRepo, type RepoAnalysis } from './lib/repo.js';
import { analyzeGitlabRepo } from './lib/gitlab.js';
import { createPullRequest } from './lib/pr.js';
import { renderReport } from './lib/report.js';
import { recommendFrameworks, type RecommendationInput } from './lib/recommend.js';
import { generateStories, generateTestCases, generateScripts, generateCi } from './lib/generate.js';
import { executeProject } from './lib/execute.js';
import { healFailures } from './lib/selfheal.js';
import { activeProvider, providerKeySet, saveSettings } from './lib/settings.js';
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

router.get('/settings', (_req, res) => {
  res.json({
    provider: activeProvider(),
    anthropicKeySet: providerKeySet('anthropic'),
    openaiKeySet: providerKeySet('openai')
  });
});

router.post('/settings', (req, res) => {
  const provider = ['openai', 'custom', 'gemini'].includes(req.body?.provider) ? req.body.provider : 'anthropic';
  const patch: Record<string, string> = { llmProvider: provider };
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
  } else if (key) {
    patch[provider === 'openai' ? 'openaiApiKey' : 'anthropicApiKey'] = key;
  }
  saveSettings(patch);
  resetClient();
  res.json({ ok: true, provider, keySet: providerKeySet(provider) });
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

router.post(
  '/projects/:id/test-cases',
  asyncHandler(async (req, res) => {
    const project = projectOr404(req, res);
    if (!project) return;
    try {
      project.testCases = await generateTestCases(project);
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
  const ciSystem = asTrimmedString(req.body?.ciSystem, 50) ?? 'github-actions';
  const framework = asTrimmedString(req.body?.framework, 50) ?? project.framework ?? 'Playwright';
  project.ci = generateCi(project, ciSystem, framework);
  save(project);
  res.json({ files: project.ci });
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

router.get('/projects/:id/report', (req, res) => {
  const project = projectOr404(req, res);
  if (!project) return;
  res.type('html').send(renderReport(project));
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

