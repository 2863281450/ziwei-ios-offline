import type { NativeAction, NativeBridge, NativeEvent } from '../web/native-api';
import { DEFAULT_MAX_TOKENS, isValidMaxTokens } from '../source/lib/ai-limits';
import { chatParameters } from '../source/lib/ai-server/chat-compat';
import { ProviderSSEError, ProviderSSEParser } from './provider-sse';

export const PWA_CONFIG_KEY = 'ziwei-pwa-config-v1';
const MAX_MODELS_BYTES = 1024 * 1024;
const DEFAULTS = { baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.2-sol', maxTokens: DEFAULT_MAX_TOKENS };
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+\-]*$/;
const CORS_ERROR = '浏览器未能连接模型服务：可能是 CORS、网络或 HTTPS 证书限制。服务商必须允许此网页来源的浏览器直连；本应用不会使用公共代理，也不能绕过 CORS。';
class BrowserFailure extends Error { constructor(readonly status: number, message: string) { super(message); } }
interface PublicConfig { baseUrl: string; model: string; maxTokens: number }
interface Job {
  id: string; action: NativeAction; controller: AbortController; timer: ReturnType<typeof setTimeout> | null;
  headers: boolean; sse: boolean; ended: boolean; cancelled: boolean; timedOut: boolean;
  network: boolean; cleaned: boolean; generation: number; secret: string;
  reader?: ReadableStreamDefaultReader<Uint8Array>;
}
export interface BrowserBridgeOptions {
  fetch: typeof fetch;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  emit(event: NativeEvent): void;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BrowserFailure(400, '请求数据结构无效。');
  return value as Record<string, unknown>;
}
function fields(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new BrowserFailure(400, '请求字段无效。');
}
function text(value: unknown, max: number, trim = true): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw new BrowserFailure(400, '文字字段无效、为空或过长。');
  return trim ? value.trim() : value;
}
function baseURL(value: unknown) {
  const raw = text(value, 2048);
  let url: URL;
  try { url = new URL(raw); } catch { throw new BrowserFailure(400, 'API 地址无效。'); }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || /^https:\/\/[^/]*@/i.test(raw)
    || url.search || url.hash || raw.includes('?') || raw.includes('#') || raw.includes('\\') || /[\u0000-\u0020\u007f]/.test(raw)) throw new BrowserFailure(400, '浏览器直连仅支持 HTTPS，地址不能包含凭据、查询或片段。');
  return url.toString().replace(/\/+$/, '');
}
function model(value: unknown) {
  const id = text(value, 128);
  if (!MODEL_ID.test(id)) throw new BrowserFailure(400, '模型名称无效。');
  return id;
}
function key(value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 4096 || !/^[\x21-\x7e]+$/.test(value)) throw new BrowserFailure(400, 'API Key 必须是单行 ASCII，不能包含空白。');
  return value;
}
function cap(value: unknown) {
  if (!isValidMaxTokens(value)) throw new BrowserFailure(400, '生成上限必须是 256–16384 之间的整数。');
  return value;
}
function noKeyInPublic(value: string, credential: string, encodedURL = false) {
  let candidate = value;
  for (let pass = 0; pass < 3; pass++) {
    if (credential && candidate.includes(credential)) throw new BrowserFailure(400, '服务地址、模型名或问题包含当前 API Key，请移除敏感凭据后重试。');
    if (!encodedURL || !/%[0-9a-f]{2}/i.test(candidate)) break;
    try { candidate = decodeURIComponent(candidate); }
    catch { throw new BrowserFailure(400, 'API 地址编码无效，请检查 HTTPS 服务地址。'); }
  }
}
function messages(value: unknown, credential: string) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 26) throw new BrowserFailure(400, '对话过长或缺少问题。');
  let size = 0;
  const result = value.map(entry => {
    const message = object(entry);
    if (message.role !== 'system' && message.role !== 'user' && message.role !== 'assistant') throw new BrowserFailure(400, '消息角色无效。');
    const content = text(message.content, 65536, false);
    noKeyInPublic(content, credential);
    size += new TextEncoder().encode(content).byteLength;
    if (size > 128 * 1024) throw new BrowserFailure(413, '对话内容过大。');
    return { role: message.role, content };
  });
  if (result[result.length - 1].role !== 'user') throw new BrowserFailure(400, '缺少当前用户问题。');
  return result;
}
function abortError() { return new DOMException('请求已取消。', 'AbortError'); }
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(abortError()); };
    signal.addEventListener('abort', abort, { once: true });
    promise.then(value => { signal.removeEventListener('abort', abort); resolve(value); }, error => { signal.removeEventListener('abort', abort); reject(error); });
    if (signal.aborted) abort();
  });
}
function httpFailure(status: number, models: boolean) {
  let message = status === 401 || status === 403 ? 'AI 服务认证失败，请检查 API Key、模型权限或组织验证。'
    : status === 429 ? 'AI 服务限流或额度不足，请稍后重试并检查账单。'
      : [404, 405, 501].includes(status) ? models ? '服务不支持模型列表接口。' : '未找到聊天接口或模型，请检查 API 地址与模型权限。'
        : status >= 300 && status < 400 ? '服务发生重定向，已为保护密钥拒绝转发，请填写最终 HTTPS 地址。'
          : status === 400 ? 'AI 服务拒绝请求参数，请检查模型及聊天接口兼容性。' : 'AI 上游服务响应异常，请稍后手动重试。';
  message += `（HTTP ${status}）${models ? '也可以手动填写模型名称。' : ''}`;
  return new BrowserFailure(status === 429 ? 429 : 502, message);
}
/** Hold back a credential-sized suffix, so a hostile service cannot echo even a split API Key. */
function secretSafeText(credential: string, send: (text: string) => void) {
  let pending = '';
  return (text: string, final = false) => {
    pending = (pending + text).split(credential).join('密钥已隐藏');
    let cut = final ? pending.length : Math.max(0, pending.length - credential.length + 1);
    if (cut > 0 && cut < pending.length && /[\uD800-\uDBFF]/.test(pending[cut - 1]) && /[\uDC00-\uDFFF]/.test(pending[cut])) cut--;
    if (cut) send(pending.slice(0, cut));
    pending = pending.slice(cut);
  };
}

/** No global storage/fetch installation and no credential persistence. Dispose forgets this session Key. */
export function createBrowserBridge(options: BrowserBridgeOptions): NativeBridge & { dispose(): void } {
  let config: PublicConfig = { ...DEFAULTS };
  let apiKey = '';
  let initializationError = '';
  let generation = 0;
  let disposed = false;
  let activeNetworks = 0;
  const jobs = new Map<string, Job>();
  const encoder = new TextEncoder();
  const providerFetch = options.fetch;
  if (options.storage) {
    try {
      const raw = options.storage.getItem(PWA_CONFIG_KEY);
      if (raw !== null && raw !== '') {
        if (typeof raw !== 'string' || raw.length > 8192 || encoder.encode(raw).byteLength > 8192) throw new Error('Invalid public configuration');
        const value = object(JSON.parse(raw)); fields(value, ['version', 'baseUrl', 'model', 'maxTokens']);
        if (value.version !== 1) throw new Error('Unsupported public configuration');
        config = { baseUrl: baseURL(value.baseUrl), model: model(value.model), maxTokens: value.maxTokens === undefined ? DEFAULT_MAX_TOKENS : cap(value.maxTokens) };
      }
    } catch { initializationError = '本机 AI 公开设置无法读取，原数据未被修改；请重新填写并明确保存设置，命盘记录不受影响。'; }
  }
  const live = (job: Job) => !disposed && !job.ended && !job.cancelled && !job.controller.signal.aborted
    && jobs.get(job.id) === job && (!job.network || job.generation === generation);
  function cancelJob(job: Job) {
    if (job.cancelled) return;
    job.cancelled = true; job.ended = true; job.secret = '';
    if (job.timer !== null) clearTimeout(job.timer);
    if (jobs.get(job.id) === job) jobs.delete(job.id);
    job.controller.abort(); void job.reader?.cancel().catch(() => {});
  }
  function emit(job: Job, event: NativeEvent, final = false) {
    if (disposed || job.cancelled || jobs.get(job.id) !== job || (!final && !live(job))) return;
    try { options.emit(event); } catch { cancelJob(job); }
  }
  function headers(job: Job, status: number, contentType: string) {
    if (!live(job) || job.headers) return;
    job.headers = true; job.sse = contentType.startsWith('text/event-stream');
    emit(job, { id: job.id, type: 'headers', status, contentType });
  }
  function chunk(job: Job, body: string) { if (live(job)) emit(job, { id: job.id, type: 'chunk', body }); }
  function end(job: Job) {
    if (!live(job)) return;
    job.ended = true; emit(job, { id: job.id, type: 'end' }, true);
  }
  function fail(job: Job, failure: unknown) {
    if (!live(job)) return;
    const error = failure instanceof BrowserFailure ? failure : failure instanceof ProviderSSEError ? new BrowserFailure(502, failure.message) : new BrowserFailure(502, CORS_ERROR);
    const message = (job.secret && error.message.includes(job.secret)) || (apiKey && error.message.includes(apiKey))
      ? 'AI 响应包含敏感凭据，已安全停止，请检查服务配置。' : error.message;
    const body = JSON.stringify({ error: message });
    if (!job.headers) { headers(job, error.status, 'application/json; charset=utf-8'); chunk(job, body); }
    else if (job.sse) chunk(job, `data: ${body}\n\n`);
    end(job);
  }
  function cleanup(job: Job) {
    if (job.cleaned) return;
    job.cleaned = true;
    if (job.timer !== null) clearTimeout(job.timer);
    if (jobs.get(job.id) === job) jobs.delete(job.id);
    void job.reader?.cancel().catch(() => {});
    try { job.reader?.releaseLock(); } catch { }
    job.reader = undefined; job.secret = '';
    if (job.network) { activeNetworks--; job.network = false; }
  }
  function publicSettings() {
    if (initializationError) throw new BrowserFailure(500, initializationError);
    return { configured: !!apiKey, ...config };
  }
  function save(payload: Record<string, unknown>, savingJob: Job) {
    fields(payload, ['baseUrl', 'model', 'apiKey', 'maxTokens']);
    const next: PublicConfig = { baseUrl: baseURL(payload.baseUrl), model: model(payload.model), maxTokens: payload.maxTokens === undefined ? config.maxTokens : cap(payload.maxTokens) };
    const nextKey = payload.apiKey === undefined || payload.apiKey === '' ? apiKey : key(payload.apiKey);
    if (!nextKey) throw new BrowserFailure(400, '本次浏览器会话尚无 API Key，请重新填写；密钥不会在刷新后保留。');
    if ((payload.apiKey === undefined || payload.apiKey === '') && new URL(next.baseUrl).origin !== new URL(config.baseUrl).origin) throw new BrowserFailure(400, '更换 API 服务来源时，请重新填写 API Key。');
    noKeyInPublic(next.baseUrl, nextKey, true); noKeyInPublic(next.model, nextKey);
    if (typeof payload.baseUrl === 'string') noKeyInPublic(payload.baseUrl, nextKey, true);
    const serialized = JSON.stringify({ version: 1, ...next });
    try { options.storage?.setItem(PWA_CONFIG_KEY, serialized); }
    catch { throw new BrowserFailure(500, 'AI 公开设置保存失败，原配置和会话密钥未更改；请检查浏览器存储权限或空间。'); }
    const changed = nextKey !== apiKey || next.baseUrl !== config.baseUrl || next.model !== config.model || next.maxTokens !== config.maxTokens;
    config = next; apiKey = nextKey; initializationError = '';
    if (changed) {
      for (const job of jobs.values()) if (job !== savingJob && job.network) {
        fail(job, new BrowserFailure(499, 'AI 设置已改变，旧请求已取消；请确认模型和费用后手动发送。')); cancelJob(job);
      }
      generation++;
    }
    return publicSettings();
  }
  function reserve(job: Job, secret: string) {
    if (!live(job)) throw abortError();
    if (activeNetworks >= 2) throw new BrowserFailure(429, '当前 AI 请求较多，请稍后重试。');
    activeNetworks++; job.network = true; job.generation = generation; job.secret = secret;
  }
  async function connect(job: Job, url: string, secret: string, body?: unknown) {
    reserve(job, secret); noKeyInPublic(url, secret, true);
    const promise = providerFetch(url, { method: body === undefined ? 'GET' : 'POST', mode: 'cors', credentials: 'omit', redirect: 'error', cache: 'no-store',
      signal: job.controller.signal, headers: { Authorization: `Bearer ${secret}`, Accept: body === undefined ? 'application/json' : 'text/event-stream', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    void promise.then(response => { if (!live(job)) void response.body?.cancel().catch(() => {}); }, () => {});
    const response = await abortable(promise, job.controller.signal);
    if (!live(job)) { void response.body?.cancel().catch(() => {}); throw abortError(); }
    if (!response.ok) { void response.body?.cancel().catch(() => {}); throw httpFailure(response.status, body === undefined); }
    return response;
  }
  async function models(job: Job, payload: Record<string, unknown>) {
    fields(payload, ['baseUrl', 'apiKey']);
    const base = baseURL(payload.baseUrl);
    let secret: string;
    if (payload.apiKey !== undefined && payload.apiKey !== '') secret = key(payload.apiKey);
    else {
      if (initializationError) throw new BrowserFailure(500, initializationError);
      if (!apiKey) throw new BrowserFailure(503, '请在本次会话填写 API Key 再检测，也可以手动填写模型名称。');
      if (new URL(base).origin !== new URL(config.baseUrl).origin) throw new BrowserFailure(400, '更换 API 服务来源时，请重新填写 API Key，也可以手动填写模型名称。');
      secret = apiKey;
    }
    if (typeof payload.baseUrl === 'string') noKeyInPublic(payload.baseUrl, secret, true);
    const response = await connect(job, `${base}/models`, secret);
    if (!/^application\/json(?:\s*;.*)?$/i.test(response.headers.get('content-type') || '') || !response.body) {
      void response.body?.cancel().catch(() => {}); throw new BrowserFailure(502, '模型列表未返回 JSON，该服务可能不兼容；也可以手动填写模型名称。');
    }
    const declared = response.headers.get('content-length');
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_MODELS_BYTES)) { void response.body.cancel().catch(() => {}); throw new BrowserFailure(502, '模型列表响应过大，也可以手动填写模型名称。'); }
    job.reader = response.body.getReader();
    const parts: Uint8Array[] = []; let size = 0;
    while (true) {
      const { value, done } = await abortable(job.reader.read(), job.controller.signal);
      if (!live(job)) throw abortError(); if (done) break;
      size += value.byteLength;
      if (size > MAX_MODELS_BYTES) throw new BrowserFailure(502, '模型列表响应过大，也可以手动填写模型名称。');
      parts.push(value);
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const part of parts) { bytes.set(part, offset); offset += part.length; }
    let source: unknown;
    try { source = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new BrowserFailure(502, '模型列表 JSON 无效，也可以手动填写模型名称。'); }
    if (!source || typeof source !== 'object' || !Array.isArray((source as Record<string, unknown>).data)) throw new BrowserFailure(502, '模型列表格式无效，也可以手动填写模型名称。');
    const unique = new Set<string>();
    for (const item of (source as { data: unknown[] }).data) {
      const id = item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>).id : undefined;
      if (typeof id === 'string' && id.length <= 128 && MODEL_ID.test(id) && !id.includes(secret)) unique.add(id);
    }
    const ids = Array.from(unique).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }) || (a < b ? -1 : a > b ? 1 : 0)).slice(0, 2000);
    if (!ids.length) throw new BrowserFailure(502, '未检测到可用模型，也可以手动填写模型名称。');
    return { models: ids };
  }
  async function chat(job: Job, payload: Record<string, unknown>) {
    if (initializationError) throw new BrowserFailure(500, initializationError);
    if (!apiKey) throw new BrowserFailure(503, '本次会话尚未填写 API Key；刷新或离开网页后需要重新填写，解读不会自动开始。');
    const selected = { ...config }; const secret = apiKey;
    const history = messages(payload.messages, secret);
    const body = { model: selected.model, stream: true, ...chatParameters(selected.model, selected.baseUrl, selected.maxTokens), messages: history };
    const response = await connect(job, `${selected.baseUrl}/chat/completions`, secret, body);
    if (!/^text\/event-stream(?:\s*;.*)?$/i.test(response.headers.get('content-type') || '') || !response.body) {
      void response.body?.cancel().catch(() => {}); throw new BrowserFailure(502, '该服务未返回 SSE 流式响应；请使用支持 stream:true 的兼容聊天接口，本应用不会猜测或自动转换完整 JSON 响应。');
    }
    headers(job, 200, 'text/event-stream; charset=utf-8');
    const safe = secretSafeText(secret, value => chunk(job, `data: ${JSON.stringify({ delta: { text: value } })}\n\n`));
    const parser = new ProviderSSEParser({ maxTokens: selected.maxTokens, onText: value => { if (live(job)) safe(value); } });
    job.reader = response.body.getReader();
    while (!parser.done) {
      const { value, done } = await abortable(job.reader.read(), job.controller.signal);
      if (!live(job)) throw abortError(); if (done) break;
      parser.push(value);
    }
    parser.finish();
    if (live(job)) { safe('', true); chunk(job, 'data: [DONE]\n\n'); end(job); }
  }
  async function run(job: Job, payload: Record<string, unknown>) {
    try {
      if (!live(job)) return;
      if (job.action === 'chat') { await chat(job, payload); return; }
      const result = job.action === 'settings:get' ? (fields(payload, []), publicSettings())
        : job.action === 'settings:save' ? save(payload, job) : await models(job, payload);
      if (live(job)) { headers(job, 200, 'application/json; charset=utf-8'); chunk(job, JSON.stringify(result)); end(job); }
    } catch (error) { if (live(job)) fail(job, error); }
    finally { cleanup(job); }
  }
  function directError(id: string, status: number, error: string) {
    if (disposed) return;
    try {
      options.emit({ id, type: 'headers', status, contentType: 'application/json; charset=utf-8' });
      options.emit({ id, type: 'chunk', body: JSON.stringify({ error }) }); options.emit({ id, type: 'end' });
    } catch { }
  }
  return {
    request(id, action, payloadJSONstring) {
      if (disposed || typeof id !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(id)) return;
      if (!['settings:get', 'settings:save', 'models', 'chat'].includes(action)) { directError(id, 400, '不支持的浏览器操作。'); return; }
      if (jobs.has(id)) { cancelJob(jobs.get(id)!); directError(id, 409, '请求编号重复，请重试。'); return; }
      if (jobs.size >= 8) { directError(id, 429, '当前请求较多，请稍后重试。'); return; }
      const max = action === 'chat' ? 128 * 1024 : 8 * 1024;
      let payload: Record<string, unknown>;
      try {
        if (typeof payloadJSONstring !== 'string' || payloadJSONstring.length > max || encoder.encode(payloadJSONstring).byteLength > max) throw new BrowserFailure(413, '请求内容过大。');
        payload = object(JSON.parse(payloadJSONstring));
      } catch (error) { directError(id, error instanceof BrowserFailure ? error.status : 400, error instanceof BrowserFailure ? error.message : 'JSON 请求无效。'); return; }
      const job: Job = { id, action, controller: new AbortController(), timer: null, headers: false, sse: false, ended: false, cancelled: false, timedOut: false, network: false, cleaned: false, generation, secret: '' };
      jobs.set(id, job);
      job.timer = setTimeout(() => {
        if (!live(job)) return;
        job.timedOut = true;
        fail(job, new BrowserFailure(504, action === 'chat' ? 'AI 解读超时，请手动重试；不会自动续写。' : '模型检测或本机操作超时，请重试；模型名称也可以手动填写。'));
        cancelJob(job);
      }, action === 'chat' ? 120000 : 20000);
      void Promise.resolve().then(() => run(job, payload));
    },
    cancel(id) { const job = jobs.get(id); if (job) cancelJob(job); },
    dispose() { if (disposed) return; disposed = true; apiKey = ''; generation++; for (const job of jobs.values()) cancelJob(job); jobs.clear(); },
  };
}
