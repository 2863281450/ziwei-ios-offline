import { SYSTEM_PROMPT, validatePayload } from '@/lib/ai-server/payload';
import { ApiError, readJson, record } from '@/lib/ai-server/security';

export const APP_ORIGIN = 'https://appassets.androidplatform.net';
export type NativeAction = 'settings:get' | 'settings:save' | 'models' | 'chat';
export interface NativeBridge {
  request(id: string, action: NativeAction, payload: string): void;
  cancel(id: string): void;
}
export type NativeEvent =
  | { id: string; type: 'headers'; status: number; contentType: string }
  | { id: string; type: 'chunk'; body: string }
  | { id: string; type: 'end' };
export interface NativeClientOptions {
  bridge?: NativeBridge;
  /** Only same-origin packaged assets can use this fallback. Never a provider transport. */
  originalFetch?: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
  maxPending?: number;
}
interface Pending {
  resolve(response: Response): void;
  reject(error: Error): void;
  signal: AbortSignal;
  onAbort(): void;
  timer: ReturnType<typeof setTimeout>;
  headers: boolean;
  noBody: boolean;
  controller?: ReadableStreamDefaultController<Uint8Array>;
  trailingSurrogate: string;
  received: number;
}

function jsonError(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
function abortError(): DOMException { return new DOMException('请求已取消。', 'AbortError'); }
function protocolError(): Error { return new Error('原生服务返回的数据无效，请重试。'); }

/** No window, storage, provider fetch or other side effects at module import time. */
export function createNativeClient(options: NativeClientOptions = {}) {
  const baseUrl = options.baseUrl ?? `${APP_ORIGIN}/chart`;
  const pending = new Map<string, Pending>();
  const encoder = new TextEncoder();
  const timeoutMs = options.timeoutMs ?? 135_000;
  const maxPending = options.maxPending ?? 8;
  let sequence = 0;
  let disposed = false;
  // Per-client prefix avoids a late callback being delivered to a reinstalled client's request.
  const prefix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

  const cleanup = (id: string): Pending | undefined => {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    clearTimeout(entry.timer);
    entry.signal.removeEventListener('abort', entry.onAbort);
    return entry;
  };
  const cancelNative = (id: string) => {
    try { options.bridge?.cancel(id); } catch { /* Cleanup must survive bridge teardown. */ }
  };
  const fail = (id: string, error: Error, cancel = true) => {
    const entry = cleanup(id);
    if (!entry) return;
    if (cancel) cancelNative(id);
    if (entry.headers) entry.controller?.error(error);
    else entry.reject(error);
  };
  const failAll = () => {
    for (const id of [...pending.keys()]) fail(id, protocolError());
  };
  const enqueue = (entry: Pending, body: string, final = false) => {
    // A Native string chunk may split a UTF-16 surrogate pair. Do not encode its halves separately.
    let text = entry.trailingSurrogate + body;
    entry.trailingSurrogate = '';
    if (!final && /[\uD800-\uDBFF]$/.test(text)) {
      entry.trailingSurrogate = text.slice(-1);
      text = text.slice(0, -1);
    }
    if (text) entry.controller!.enqueue(encoder.encode(text));
  };

  /** Native supplies base64 of the ENTIRE UTF-8 JSON event, not base64 chunk bodies. */
  const dispatch = (encoded: string): void => {
    let value: unknown;
    try {
      if (typeof encoded !== 'string' || encoded.length > 3_000_000
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) throw protocolError();
      const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
      value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch { failAll(); return; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) { failAll(); return; }
    const event = value as Record<string, unknown>;
    if (typeof event.id !== 'string') { failAll(); return; }
    const id = event.id;
    const entry = pending.get(id);
    // Completed/cancelled request callbacks are harmless; never revive a stream.
    if (!entry) return;
    try {
      if (event.type === 'headers') {
        if (entry.headers || !Number.isInteger(event.status) || (event.status as number) < 200
          || (event.status as number) > 599 || typeof event.contentType !== 'string'
          || event.contentType.length > 256 || /[\r\n]/.test(event.contentType)) throw protocolError();
        const status = event.status as number;
        entry.noBody = [204, 205, 304].includes(status);
        const stream = entry.noBody ? null : new ReadableStream<Uint8Array>({
          start(controller) { entry.controller = controller; },
          cancel() { if (cleanup(id)) cancelNative(id); },
        });
        const response = new Response(stream, { status, headers: {
          'Content-Type': event.contentType, 'Cache-Control': 'no-store',
        } });
        entry.headers = true;
        entry.resolve(response);
      } else if (event.type === 'chunk') {
        if (!entry.headers || typeof event.body !== 'string' || entry.noBody) throw protocolError();
        entry.received += event.body.length;
        if (entry.received > 2_000_000) throw protocolError();
        enqueue(entry, event.body);
      } else if (event.type === 'end') {
        if (!entry.headers) throw protocolError();
        if (!entry.noBody) { enqueue(entry, '', true); entry.controller!.close(); }
        cleanup(id);
      } else throw protocolError();
    } catch { fail(id, protocolError()); }
  };

  const requestNative = (action: NativeAction, payload: unknown, signal: AbortSignal): Promise<Response> => {
    if (signal.aborted) return Promise.reject(abortError());
    if (disposed || !options.bridge) return Promise.resolve(jsonError(503, '原生 AI 桥不可用，请在独立版应用内打开；离线排盘仍可使用。'));
    if (pending.size >= maxPending) return Promise.resolve(jsonError(429, '当前请求较多，请稍后重试。'));
    const id = `${prefix}-${++sequence}`;
    return new Promise<Response>((resolve, reject) => {
      const onAbort = () => fail(id, abortError());
      const timer = setTimeout(() => fail(id, new DOMException('原生 AI 请求超时，请稍后重试。', 'TimeoutError')), timeoutMs);
      const entry: Pending = { resolve, reject, signal, onAbort, timer, headers: false, noBody: false, trailingSurrogate: '', received: 0 };
      pending.set(id, entry);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) { onAbort(); return; }
      try { options.bridge!.request(id, action, JSON.stringify(payload)); }
      catch { fail(id, new Error('无法连接原生 AI 服务，请重试。')); }
    });
  };

  const nativeFetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), baseUrl);
    const request = input instanceof Request ? new Request(input, init) : new Request(url, init);
    if (request.signal.aborted) throw abortError();
    // No localhost fallback, external provider access, or arbitrary cross-origin fetch from JS.
    if (url.origin !== APP_ORIGIN) return jsonError(403, '独立版禁止网页直接访问外部地址，请通过原生 AI 服务连接。');
    const method = request.method.toUpperCase();
    const route = url.pathname;
    const known = ['/api/ai-settings', '/api/ai-models', '/api/interpret'].includes(route);
    if (!known) {
      if (route.startsWith('/api/')) return jsonError(404, '独立版没有此接口。');
      if (!options.originalFetch) return jsonError(503, '本机资源不可用。');
      // Refuse redirects so a packaged URL cannot redirect the fallback to an external provider.
      return options.originalFetch(new Request(request, { redirect: 'error' }));
    }
    if ((route === '/api/ai-settings' && method !== 'GET' && method !== 'POST')
      || (route !== '/api/ai-settings' && method !== 'POST')) return jsonError(405, '请求方式不支持。');
    if (!options.bridge || disposed) return jsonError(503, '原生 AI 桥不可用，请在独立版应用内打开；离线排盘仍可使用。');
    if (route === '/api/ai-settings' && method === 'GET') return requestNative('settings:get', {}, request.signal);
    let payload: unknown;
    try {
      const inputBody = await readJson(request, route === '/api/interpret' ? 128 * 1024 : 8 * 1024);
      if (request.signal.aborted) throw abortError();
      if (route === '/api/interpret') {
        const validated = validatePayload(inputBody);
        payload = { messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `以下是去除出生个人资料的命盘数据，仅作文化解读参考：\n${JSON.stringify(validated.chart)}` },
          ...validated.messages,
        ] };
      } else {
        const raw = record(inputBody);
        const fields = route === '/api/ai-settings' ? ['baseUrl', 'apiKey', 'model', 'maxTokens'] : ['baseUrl', 'apiKey'];
        payload = Object.fromEntries(fields.filter(field => raw[field] !== undefined).map(field => [field, raw[field]]));
      }
    } catch (error) {
      if (request.signal.aborted) throw abortError();
      return error instanceof ApiError ? jsonError(error.status, error.message) : jsonError(400, '请求数据无效。');
    }
    return requestNative(route === '/api/interpret' ? 'chat' : route === '/api/ai-models' ? 'models' : 'settings:save', payload, request.signal);
  };

  return {
    fetch: nativeFetch,
    dispatch,
    get pendingCount() { return pending.size; },
    dispose() {
      disposed = true;
      for (const id of [...pending.keys()]) fail(id, abortError());
    },
  };
}

export interface NativeHost {
  ZiweiNative?: NativeBridge;
  __ziweiNativeDispatch?: (base64: string) => void;
  fetch: typeof fetch;
  location: { href: string };
}
const installed = new WeakMap<NativeHost, { uninstall(): void }>();

/** Call before mounting the original pages; import alone never mutates globals. */
export function installNativeApi(host: NativeHost = window as unknown as NativeHost, options: Pick<NativeClientOptions, 'timeoutMs' | 'maxPending'> = {}) {
  const previousInstall = installed.get(host);
  if (previousInstall) return previousInstall;
  const originalFetch = host.fetch;
  const originalDispatch = host.__ziweiNativeDispatch;
  const client = createNativeClient({ ...options, bridge: host.ZiweiNative, originalFetch: originalFetch.bind(host), baseUrl: host.location.href });
  host.fetch = client.fetch;
  host.__ziweiNativeDispatch = client.dispatch;
  let uninstalled = false;
  const installation = {
    uninstall() {
      if (uninstalled) return;
      uninstalled = true;
      client.dispose();
      if (host.fetch === client.fetch) host.fetch = originalFetch;
      if (host.__ziweiNativeDispatch === client.dispatch) {
        if (originalDispatch) host.__ziweiNativeDispatch = originalDispatch;
        else delete host.__ziweiNativeDispatch;
      }
      installed.delete(host);
    },
  };
  installed.set(host, installation);
  return installation;
}
