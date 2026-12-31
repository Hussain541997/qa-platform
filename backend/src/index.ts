import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { config, llmEnabled } from './config.js';
import { router } from './routes.js';
import { loadSettings } from './lib/settings.js';
import type { NextFunction, Request, Response } from 'express';

loadSettings();

const app = express();
const startedAt = Date.now();

app.use(helmet({ contentSecurityPolicy: false }));
app.use(
  cors({
    origin: process.env.CORS_ORIGIN
      ? process.env.CORS_ORIGIN.split(',').map((o) => o.trim())
      : ['http://localhost:5173', 'http://127.0.0.1:5173']
  })
);
app.use(express.json({ limit: '5mb' }));

// Tiny request logger — method, path, status, duration.
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    if (ms > 500 || res.statusCode >= 400) {
      console.log(`${req.method} ${req.originalUrl} ${res.statusCode} ${ms}ms`);
    }
  });
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    llm: config.anthropicApiKey || config.openaiApiKey || config.customApiKey || config.geminiApiKey
      ? config.llmProvider
      : 'mock (set a provider API key)',
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    version: '0.2.0'
  });
});

// Optional API-token gate: when API_TOKEN is configured, all /api routes
// (except /api/health) require `Authorization: Bearer <token>`.
app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  if (!config.apiToken || req.path === '/health') return next();
  const header = req.headers.authorization ?? '';
  if (header === `Bearer ${config.apiToken}`) return next();
  res.status(401).json({ error: 'Unauthorized — valid API token required' });
});

app.use('/api', router);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Unknown API route' });
});

// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[api] unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

const server = app.listen(config.port, () => {
  console.log(`TestForge AI backend on http://localhost:${config.port}`);
  console.log(`LLM: ${llmEnabled ? 'Claude API' : 'mock mode (set ANTHROPIC_API_KEY in .env)'}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    console.log(`\n${signal} received — shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5_000).unref();
  });
}
