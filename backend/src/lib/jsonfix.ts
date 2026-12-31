/**
 * Lenient JSON handling for LLM output. Models frequently emit raw newlines,
 * tabs or invalid escape sequences (\p, \., \' …) inside string values, which
 * strict JSON.parse rejects. sanitizeJsonText walks the text tracking string
 * state and escapes offending characters so the result parses.
 */
export function sanitizeJsonText(text: string): string {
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

/**
 * Extract and parse the first JSON array/object from LLM text (fenced or
 * bare). Falls back to the lenient sanitizer when strict parsing fails.
 * Throws if nothing parseable is found.
 */
export function parseJsonLenient(text: string): unknown {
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
