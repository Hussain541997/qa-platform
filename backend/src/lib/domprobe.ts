import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config, defaultExecRepoPath } from '../config.js';

const execFileAsync = promisify(execFile);

const PROBE_BUDGET_MS = 120_000;
const MAX_PAGES = 6;
const MAX_ELEMENTS_PER_PAGE = 120;

/**
 * Runs a throwaway Playwright script inside the executor workspace that visits
 * the project's target URL (plus any in-app paths extracted from failing specs)
 * and dumps the interactive elements of each page — roles, accessible names,
 * placeholders, test ids. The result is ground truth for locator repair.
 *
 * Returns a human-readable context block, or '' when probing isn't possible
 * (no target URL, missing browser, timeout) — healing must never hard-fail on it.
 */
export async function captureDomSnapshots(targetUrl: string | undefined, paths: string[]): Promise<string> {
  if (!targetUrl || !(await fs.stat(config.execRepoPath).then(() => true).catch(() => false))) return '';

  const urls = [targetUrl];
  for (const p of paths) {
    if (urls.length >= MAX_PAGES) break;
    if (!p.startsWith('/') || p.startsWith('//')) continue;
    const u = new URL(targetUrl);
    urls.push(`${u.origin}${p}`);
  }

  const probePath = path.join(config.execRepoPath, '_domprobe.mjs');
  const probeSource = `import { chromium } from '@playwright/test';
const urls = JSON.parse(process.env.DOM_PROBE_URLS);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
for (const url of urls) {
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(800);
    const snap = await page.evaluate((max) => {
      const els = [...document.querySelectorAll('a,button,input,select,textarea,[role],[data-testid]')];
      const out = [];
      for (const el of els) {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        if (r.width < 1 || r.height < 1 || cs.visibility === 'hidden' || cs.display === 'none') continue;
        const name = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('data-testid') || el.getAttribute('name') || el.getAttribute('title') || el.innerText || el.value || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
        out.push({ tag: el.tagName.toLowerCase(), type: el.getAttribute('type') || '', role: el.getAttribute('role') || '', name });
        if (out.length >= max) break;
      }
      return { url: location.href, title: document.title, elements: out };
    }, ${MAX_ELEMENTS_PER_PAGE});
    console.log('SNAP:' + JSON.stringify(snap));
  } catch (e) {
    console.log('SNAP:' + JSON.stringify({ url, error: String(e).slice(0, 200) }));
  }
}
await browser.close();
`;

  try {
    await fs.writeFile(probePath, probeSource, 'utf8');
    const { stdout } = await execFileAsync(
      process.execPath,
      [probePath],
      {
        cwd: config.execRepoPath,
        env: { ...process.env, DOM_PROBE_URLS: JSON.stringify(urls) },
        timeout: PROBE_BUDGET_MS,
        maxBuffer: 8 * 1024 * 1024
      }
    );
    return formatSnapshots(stdout, urls);
  } catch {
    return '';
  } finally {
    await fs.rm(probePath, { force: true }).catch(() => {});
  }
}

function formatSnapshots(stdout: string, requested: string[]): string {
  const blocks: string[] = [];
  let chars = 0;
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('SNAP:')) continue;
    try {
      const snap = JSON.parse(line.slice(5)) as {
        url?: string; title?: string; error?: string;
        elements?: Array<{ tag: string; type: string; role: string; name: string }>;
      };
      const header = `PAGE ${snap.url ?? '?'}${snap.title ? ` — "${snap.title}"` : ''}${snap.error ? ` [probe error: ${snap.error}]` : ''}`;
      const rows = (snap.elements ?? []).map((e) => {
        const bits = [e.tag];
        if (e.type) bits.push(`type=${e.type}`);
        if (e.role) bits.push(`role=${e.role}`);
        if (e.name) bits.push(`name="${e.name}"`);
        return `  ${bits.join(' ')}`;
      });
      const block = `${header}\n${rows.join('\n') || '  (no interactive elements found)'}`;
      if (chars + block.length > 24_000) break;
      blocks.push(block);
      chars += block.length;
    } catch { /* skip malformed line */ }
  }
  if (!blocks.length) return '';
  return `LIVE DOM SNAPSHOTS (captured by a real browser just now — these element names/roles are ground truth for locators):\n\n${blocks.join('\n\n')}`;
}

/** Extract in-app paths (e.g. /login, /cart) referenced by spec files. */
export function extractSpecPaths(fileContents: string[]): string[] {
  const paths = new Set<string>();
  for (const content of fileContents) {
    for (const m of content.matchAll(/page\.goto\(\s*['"`]([^'"`]+)['"`]/g)) {
      const p = m[1];
      if (p.startsWith('/') && !p.startsWith('//') && p.length < 200) paths.add(p.split('?')[0]);
      if (paths.size >= MAX_PAGES) return [...paths];
    }
  }
  return [...paths];
}
