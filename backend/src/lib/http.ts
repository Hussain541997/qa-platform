import type { NextFunction, Request, RequestHandler, Response } from 'express';

/** Wrap an async route handler so rejections reach the error middleware. */
export function asyncHandler(fn: RequestHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function badRequest(res: Response, message: string): void {
  res.status(400).json({ error: message });
}

export function notFound(res: Response, message = 'Not found'): void {
  res.status(404).json({ error: message });
}

export function serverError(res: Response, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error('[api] error:', message);
  res.status(500).json({ error: 'Internal server error' });
}

export function asTrimmedString(value: unknown, max = 10_000): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

export function asHttpUrl(value: unknown): string | undefined {
  const s = asTrimmedString(value, 2048);
  if (!s) return undefined;
  try {
    const url = new URL(s);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

export function asUuid(value: unknown): string | undefined {
  const s = asTrimmedString(value, 64);
  return s && /^[0-9a-f-]{36}$/i.test(s) ? s : undefined;
}

export function asOneOf<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  const s = asTrimmedString(value, 50);
  return s && (allowed as readonly string[]).includes(s) ? (s as T) : undefined;
}
