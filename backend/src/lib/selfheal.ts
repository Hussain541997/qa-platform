import fs from 'node:fs';
import path from 'node:path';
import { complete } from './llm.js';
import type { Project, GeneratedFile } from './store.js';
import { captureDomSnapshots, extractSpecPaths } from './domprobe.js';

const DEBUG_LOG = path.resolve(process.cwd(), 'data', 'selfheal-debug.log');
function debugLog(msg: string): void {
  try { fs.appendFileSync(DEBUG_LOG, `[${new Date().toISOString()}] ${msg}\n`); } catch { /* noop */ }
}

interface PwFailure {
  title: string;
  file?: string;
  error?: string;
}

interface RepoAnalysisLike {
  snippets?: Array<{ path: string; content: string }>;
}

const FILES_BUDGET = 90_000;
const SNIPPETS_BUDGET = 12_000;

/**
 * Lenient JSON repair for LLM output: models frequently emit raw newlines,
 * tabs or invalid escape sequences (\p, \., \' …) inside string values, which
 * strict JSON.parse rejects. Walks the text tracking string state and escapes
 * offending characters so the result parses.
 */
function sanitizeJsonText(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!inString) {
      out += ch;
      if (ch === '"') inString = true;
      continue;
    }
    if (ch === '\\') {
      const next = text[i + 1];
      if (next === '"' || next === '\\' || next === '/' || next === 'b' || next === 'f' || next === 'n' || next === 'r' || next === 't') {
        out += ch + next;
        i++;
        continue;
      }
      if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) {
        out += text.slice(i, i + 6);
        i += 5;
        continue;
      }
      // Invalid escape — emit a literal backslash and reprocess the char.
      out += '\\\\';
      continue;
    }
    if (ch === '"') {
      inString = false;
      out += ch;
      continue;
    }
    if (ch === '\n') { out += '\\n'; continue; }
    if (ch === '\r') { out += '\\r'; continue; }
    if (ch === '\t') { out += '\\t'; continue; }
    const code = ch.charCodeAt(0);
    if (code < 0x20) { out += `\\u${code.toString(16).padStart(4, '0')}`; continue; }
    out += ch;
  }
  return out;
}

function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.search(/[[{]/);
  const end = Math.max(candidate.lastIndexOf(']'), candidate.lastIndexOf('}'));
  const slice = candidate.slice(start, end + 1);
  try {
    return JSON.parse(slice);
  } catch {
    return JSON.parse(sanitizeJsonText(slice));
  }
}

/**
 * Self-healing loop v2. Gathers three evidence sources before asking the LLM:
 *  1. LIVE DOM snapshots — a real browser visits the target app and dumps the
 *     actual interactive elements, so locator fixes are grounded in reality.
 *  2. FULL GENERATED CODEBASE — every spec, page object and fixture (fixes
 *     cross-file bugs like missing exports or page-object method mismatches).
 *  3. REPO SNIPPETS — existing test/page-object conventions from the analyzed
 *     codebase, when repo analysis was run.
 * Only files that need changes are returned; everything else is untouched.
 */
export async function healFailures(
  project: Project
): Promise<{ updated: string[]; mocked: boolean; domProbed?: boolean }> {
  const failures = (project.execution?.failures ?? []) as PwFailure[];
  const scripts = project.scripts ?? [];
  if (!failures.length || !scripts.length) {
    return { updated: [], mocked: false };
  }

  const failingFiles = new Set(failures.map((f) => f.file).filter(Boolean) as string[]);
  const isSpec = (f: GeneratedFile) => /\.(spec|test)\.[jt]sx?$/.test(f.path);

  // --- Evidence 1: live DOM -------------------------------------------------
  const failingSpecContents = scripts
    .filter((f) => isSpec(f) && failingFiles.has(f.path))
    .map((f) => f.content);
  const domContext = await captureDomSnapshots(
    project.targetUrl,
    extractSpecPaths(failingSpecContents.length ? failingSpecContents : scripts.filter(isSpec).map((f) => f.content))
  );

  // --- Evidence 2: full generated codebase ----------------------------------
  const priority = (f: GeneratedFile) =>
    failingFiles.has(f.path) ? 0 : isSpec(f) ? 1 : 2;
  const ordered = [...scripts].sort((a, b) => priority(a) - priority(b) || a.path.localeCompare(b.path));
  const filesContext: string[] = [];
  let budget = FILES_BUDGET;
  for (const f of ordered) {
    const chunk = `--- ${f.path} ---\n${f.content}`;
    if (chunk.length > budget) {
      if (filesContext.length) break;
      filesContext.push(chunk.slice(0, budget));
      break;
    }
    filesContext.push(chunk);
    budget -= chunk.length;
  }

  // --- Evidence 3: repo conventions -----------------------------------------
  const snippets = (project.repo as RepoAnalysisLike | undefined)?.snippets ?? [];
  let snippetBudget = SNIPPETS_BUDGET;
  const snippetContext = snippets
    .map((s) => `--- ${s.path} ---\n${s.content.slice(0, 4_000)}`)
    .filter((c) => {
      if (c.length > snippetBudget) return false;
      snippetBudget -= c.length;
      return true;
    })
    .join('\n\n');

  const failureText = failures
    .map((f, i) => `${i + 1}. ${f.title}\n   file: ${f.file ?? 'unknown'}\n   error: ${(f.error ?? '').slice(0, 800)}`)
    .join('\n');

  const sections = [
    `You are a staff SDET fixing failing Playwright tests for the app at ${project.targetUrl ?? 'the configured target URL'}.`,
    '',
    'FAILING TESTS:',
    failureText,
    '',
    domContext || 'LIVE DOM SNAPSHOTS: unavailable (no target URL or browser probe failed) — rely on error messages and code.',
    '',
    snippetContext ? `EXISTING CODEBASE CONVENTIONS (from repo analysis — match these locator/style patterns):\n\n${snippetContext}` : '',
    '',
    'GENERATED FILES (specs, page objects, fixtures — the COMPLETE generated codebase):',
    filesContext.join('\n\n'),
    '',
    'RULES:',
    '- Fix root causes: wrong locators, timing/race conditions, bad assertions, missing waits, cross-file mismatches (e.g. a spec calls a fixture/page-object method that does not exist or has a different name).',
    '- The DOM snapshots show the REAL element names/roles/placeholders on the live pages. Prefer locators that match them: getByPlaceholder, getByLabel, getByRole with the exact accessible name, getByTestId when a data-testid exists.',
    '- For login forms and inputs, placeholder text is usually the most reliable locator.',
    '- Add explicit waits (expect(locator).toBeVisible(), waitForLoadState) where failures show timing issues.',
    '- Do NOT weaken assertions just to make tests pass — fix the test or the interaction.',
    '- If a page-object method is missing or renamed, update BOTH the page object and every spec/fixture that calls it.',
    '- You may return ANY generated file that needs changes — specs, page objects, or fixtures.',
    '',
    'Return ONLY a JSON array of corrected files: [{ "path": "<same path>", "content": "<full corrected file>" }]',
    'Include ONLY files that need changes.'
  ].filter((s) => s !== '');

  const prompt = sections.join('\n');

  const mock = () => '[]';
  debugLog(`heal start: failures=${failures.length} files=${scripts.length} promptChars=${prompt.length} domProbed=${Boolean(domContext)}`);
  const { text, mocked } = await complete(prompt, mock);
  if (mocked) return { updated: [], mocked: true };
  debugLog(`llm response chars=${text.length} head=${JSON.stringify(text.slice(0, 200))} tail=${JSON.stringify(text.slice(-200))}`);

  let parsed: unknown;
  try {
    parsed = extractJson(text);
  } catch (e) {
    debugLog(`json parse failed: ${e instanceof Error ? e.message : e}`);
    return { updated: [], mocked: false };
  }
  const fixes = Array.isArray(parsed)
    ? (parsed as GeneratedFile[]).filter(
        (f) => f && typeof f.path === 'string' && typeof f.content === 'string'
      )
    : [];

  const byPath = new Map(scripts.map((f) => [f.path, f]));
  const updated: string[] = [];
  for (const fix of fixes) {
    if (byPath.has(fix.path)) {
      byPath.get(fix.path)!.content = fix.content;
      updated.push(fix.path);
    }
  }
  project.scripts = scripts;
  return { updated, mocked: false, domProbed: Boolean(domContext) };
}
