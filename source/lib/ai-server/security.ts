export class ApiError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

export function jsonResponse(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function errorResponse(error: unknown): Response {
  return error instanceof ApiError
    ? jsonResponse({ error: error.message }, error.status)
    : jsonResponse({ error: '服务暂时不可用，请稍后重试。' }, 500);
}

export function isLoopback(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname.toLowerCase());
}

/** Do not trust forwarded headers: these endpoints are only for a local browser/tool. */
export function requireLocal(request: Request): void {
  const host = request.headers.get('host');
  if (!host || !/^(localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?$/i.test(host)) {
    throw new ApiError(403, '仅允许本机访问。');
  }
  const requestUrl = new URL(request.url);
  let expected: URL;
  try { expected = new URL(`${requestUrl.protocol}//${host}`); }
  catch { throw new ApiError(403, '访问来源无效。'); }
  // Next normalizes loopback URL aliases to localhost; the raw Host still defines browser origin.
  if (!['http:', 'https:'].includes(requestUrl.protocol) || !isLoopback(requestUrl.hostname)
    || requestUrl.port !== expected.port) {
    throw new ApiError(403, '仅允许本机访问。');
  }
  const origin = request.headers.get('origin');
  if (origin !== null && origin !== expected.origin) {
    throw new ApiError(403, '请从本机同源页面访问。');
  }
}

export async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type') || '')) {
    throw new ApiError(415, '请使用 application/json 请求。');
  }
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) {
    throw new ApiError(413, '请求内容过大。');
  }
  if (!request.body) throw new ApiError(400, '请求内容不能为空。');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new ApiError(413, '请求内容过大。');
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, 'JSON 内容无效。');
  } finally { reader.releaseLock(); }
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiError(400, '数据结构无效。');
  return value as Record<string, unknown>;
}

export function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    throw new ApiError(400, '文字字段无效或过长。');
  }
  return value.trim();
}

export function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new ApiError(400, '数值字段无效。');
  }
  return value;
}
