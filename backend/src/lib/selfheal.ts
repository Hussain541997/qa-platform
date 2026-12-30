import { complete } from './llm.js';
import type { Project, GeneratedFile } from './store.js';

interface PwFailure {
  title: string;
  file?: string;
  error?: string;
}

function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.search(/[[{]/);
  const end = Math.max(candidate.lastIndexOf(']'), candidate.lastIndexOf('}'));
  return JSON.parse(candidate.slice(start, end + 1));
}

/**
 * Self-healing loop: feeds Playwright failure details + the generated spec
 * contents back to the LLM and asks for corrected file contents. Only files
 * that need changes are returned; everything else is left untouched.
 */
export async function healFailures(
  project: Project
): Promise<{ updated: string[]; mocked: boolean }> {
  const failures = (project.execution?.failures ?? []) as PwFailure[];
  const scripts = project.scripts ?? [];
  if (!failures.length || !scripts.length) {
    return { updated: [], mocked: false };
  }

  const specFiles = scripts.filter((f) => /\.(spec|test)\.[jt]sx?$/.test(f.path));
  const failureText = failures
    .map((f, i) => `${i + 1}. ${f.title}\n   file: ${f.file ?? 'unknown'}\n   error: ${(f.error ?? '').slice(0, 400)}`)
    .join('\n');

  const filesContext = specFiles
    .map((f) => `--- ${f.path} ---\n${f.content.slice(0, 12_000)}`)
    .join('\n\n');

  const prompt = `You are a staff SDET fixing failing Playwright tests.

FAILING TESTS:
${failureText}

GENERATED SPEC FILES:
${filesContext}

Fix the root causes — wrong locators, timing issues, bad assertions, missing waits.
Prefer resilient locators: getByRole, getByLabel, getByTestId over CSS/XPath.
Do NOT weaken assertions just to make tests pass — fix the test or the interaction.

Return ONLY a JSON array of corrected files: [{ "path": "<same path>", "content": "<full corrected file>" }]
Include ONLY files that need changes. If a failure is an environment/app issue unrelated to the spec, leave that file unchanged.`;

  const mock = () => '[]';
  const { text, mocked } = await complete(prompt, mock);
  if (mocked) return { updated: [], mocked: true };

  let parsed: unknown;
  try {
    parsed = extractJson(text);
  } catch {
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
  return { updated, mocked: false };
}
