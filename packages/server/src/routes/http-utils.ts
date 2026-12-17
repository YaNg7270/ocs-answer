import type { Context } from 'hono';
import { ZodError } from 'zod';

export function formatZodError(err: ZodError): { error: string; details: Array<{ path: string; message: string }> } {
  const details = err.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message
  }));
  const first = details[0];
  return {
    error: first ? `参数校验失败 (${first.path || 'body'}): ${first.message}` : '请求参数校验失败',
    details
  };
}

export async function parseJsonBody(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return null;
  }
}

export function getClientIp(c: Context): string {
  const forwarded = c.req.header('x-forwarded-for');
  if (forwarded) {
    return forwarded.split(',')[0]?.trim() || '127.0.0.1';
  }
  return c.req.header('x-real-ip') ?? '127.0.0.1';
}
