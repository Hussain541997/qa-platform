import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';

/** Extracts plain text from an uploaded PRD file. */
export async function extractPrdText(filePath: string, originalName: string): Promise<string> {
  const ext = path.extname(originalName).toLowerCase();
  let text: string;

  if (ext === '.pdf') {
    const pdfParse = (await import('pdf-parse')).default;
    const buffer = await fs.readFile(filePath);
    text = (await pdfParse(buffer)).text;
  } else if (ext === '.docx') {
    const mammoth = await import('mammoth');
    const result = await mammoth.extractRawText({ path: filePath });
    text = result.value;
  } else {
    text = await fs.readFile(filePath, 'utf8');
  }

  text = text.trim();
  if (!text) throw new Error(`Could not extract text from ${originalName}`);
  return text.slice(0, config.prdMaxChars);
}

/** Fetches a PRD from a public URL (HTML pages are stripped to text). */
export async function fetchPrdFromUrl(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'qa-platform/0.1' },
    redirect: 'follow',
    signal: AbortSignal.timeout(30_000)
  });
  if (!res.ok) throw new Error(`Fetch failed: HTTP ${res.status}`);
  const contentType = res.headers.get('content-type') ?? '';
  const raw = await res.text();

  let text: string;
  if (contentType.includes('html')) {
    text = raw
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ')
      .trim();
  } else {
    text = raw.trim();
  }
  if (text.length < 50) throw new Error('Fetched page has too little text to be a PRD');
  return text.slice(0, config.prdMaxChars);
}
