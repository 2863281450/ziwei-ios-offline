import assert from 'node:assert/strict';
import { createBrowserBridge, PWA_CONFIG_KEY } from './backend';
import { ProviderSSEParser, MAX_PROVIDER_BUFFER_BYTES, MAX_PROVIDER_EVENT_BYTES, MAX_PROVIDER_OUTPUT_CHARS } from './provider-sse';
import { createNativeClient, type NativeAction, type NativeEvent } from '../web/native-api';
import { generateChart } from '../source/lib/ziwei/algorithm';
import { TOPIC_PROMPTS, originalPalacePrompt, originalSiHuaPrompt } from '../source/lib/ai-original-prompts';
import { readInterpretationStream } from '../source/lib/ai-stream';

const KEY = 'PUBLIC_TEST_ONLY_FAKE_PWA_KEY';
const NEW_KEY = 'PUBLIC_TEST_ONLY_DIFFERENT_KEY';
const BASE = 'https://provider.example.invalid/exact/v1';
const MODEL = 'gpt-6.2-sol';
const chart = generateChart({ year: 1990, month: 6, day: 15, hour: 4, gender: 'male', name: 'FAKE_PRIVATE_NAME', city: 'FAKE_PRIVATE_CITY' });
const encoder = new TextEncoder();
function encode(value: unknown) { return encoder.encode(JSON.stringify(value)); }
function delta(text: string) { return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`; }
function sse(source = delta('模拟文化解读') + 'data: [DONE]\n\n') { return new Response(source, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } }); }
function json(value: unknown, status = 200) { return Response.json(value, { status }); }
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function flush() { for (let index = 0; index < 3; index++) await new Promise<void>(resolve => setImmediate(resolve)); }
class MemoryStorage {
  values = new Map<string, string>(); writes: string[] = []; blocked = false; quota = false;
  getItem(key: string) { assert.equal(key, PWA_CONFIG_KEY); if (this.blocked) throw new Error('PRIVATE_STORAGE_DETAIL'); return this.values.get(key) ?? null; }
  setItem(key: string, value: string) {
    assert.equal(key, PWA_CONFIG_KEY); assert.ok(!value.includes(KEY)); assert.ok(!value.includes(NEW_KEY));
    if (this.blocked || this.quota) throw new Error('PRIVATE_STORAGE_DETAIL');
    this.values.set(key, value); this.writes.push(value);
  }
}
interface FetchCall { url: string; init: RequestInit }
function fixture(storage = new MemoryStorage()) {
  const events: NativeEvent[] = [], calls: FetchCall[] = [];
  let handler: (call: FetchCall) => Promise<Response> = async () => sse();
  const bridge = createBrowserBridge({ storage, fetch: async (url, init) => {
    const call = { url: String(url), init: init! }; calls.push(call);
    assert.ok(!call.url.includes(KEY) && !call.url.includes(NEW_KEY));
    assert.equal(init?.mode, 'cors'); assert.equal(init?.credentials, 'omit'); assert.equal(init?.redirect, 'error'); assert.equal(init?.cache, 'no-store');
    return handler(call);
  }, emit: event => { events.push(event); client.dispatch(Buffer.from(JSON.stringify(event), 'utf8').toString('base64')); } });
  const client = createNativeClient({ bridge, originalFetch: async () => { throw new Error('Virtual API must not use fallback network'); } });
  const post = (path: string, value: unknown, signal?: AbortSignal) => client.fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value), signal });
  const get = () => client.fetch('/api/ai-settings', { cache: 'no-store' });
  const save = (value: Record<string, unknown> = {}) => post('/api/ai-settings', { baseUrl: BASE, model: MODEL, apiKey: KEY, ...value });
  const chat = (question = '  我的事业如何？请直接回答。  ', signal?: AbortSignal) => post('/api/interpret', {
    chart, timeContext: { view: 'liunian', currentYear: 2026, selectedYear: 2027 }, messages: [{ role: 'user', content: question }],
  }, signal);
  const eventBody = (id: string) => events.filter((event): event is Extract<NativeEvent, { type: 'chunk' }> => event.id === id && event.type === 'chunk').map(event => event.body).join('');
  return { bridge, client, calls, events, storage, get, post, save, chat, eventBody,
    setHandler(next: typeof handler) { handler = next; },
    dispose() { client.dispose(); bridge.dispose(); },
  };
}
async function failure(response: Response, status: number, match?: RegExp) {
  assert.equal(response.status, status);
  const raw = await response.text(); const body = JSON.parse(raw);
  assert.equal(typeof body.error, 'string');
  for (const unsafe of [KEY, NEW_KEY, 'PRIVATE_PROVIDER', 'PRIVATE_STORAGE_DETAIL', BASE]) assert.ok(!raw.includes(unsafe));
  if (match) assert.match(body.error, match);
}
class FakeClock {
  private readonly oldSet = globalThis.setTimeout;
  private readonly oldClear = globalThis.clearTimeout;
  private next = 0;
  private timers = new Map<number, { callback: () => void; delay: number }>();
  install() {
    globalThis.setTimeout = ((callback: () => void, delay?: number) => {
      const id = ++this.next; this.timers.set(id, { callback, delay: delay ?? 0 }); return id;
    }) as unknown as typeof setTimeout;
    globalThis.clearTimeout = ((id: unknown) => { this.timers.delete(Number(id)); }) as typeof clearTimeout;
  }
  fire(delay: number) { for (const [id, value] of [...this.timers]) if (value.delay === delay) { this.timers.delete(id); value.callback(); } }
  restore() { globalThis.setTimeout = this.oldSet; globalThis.clearTimeout = this.oldClear; }
}
function parseSource(source: string, split?: number, maxTokens = 8192) {
  let text = ''; const parser = new ProviderSSEParser({ maxTokens, onText: part => { text += part; } });
  const bytes = encoder.encode(source);
  if (split === undefined) parser.push(bytes); else { parser.push(bytes.slice(0, split)); parser.push(bytes.slice(split)); }
  parser.finish(); return text;
}

async function main() {
  let count: number = 0; const check = () => { count++; };
  assert.equal(PWA_CONFIG_KEY, 'ziwei-pwa-config-v1'); check();
  {
    const f = fixture();
    try {
      assert.deepEqual(await (await f.get()).json(), { configured: false, baseUrl: 'https://api.openai.com/v1', model: MODEL, maxTokens: 4096 });
      assert.equal(f.calls.length, 0); await failure(await f.chat(), 503, /重新填写|重新|本次会话/); check();
      const saved = await f.save({ maxTokens: 8192 });
      assert.deepEqual(await saved.json(), { configured: true, baseUrl: BASE, model: MODEL, maxTokens: 8192 });
      const stored = f.storage.values.get(PWA_CONFIG_KEY)!;
      assert.deepEqual(JSON.parse(stored), { version: 1, baseUrl: BASE, model: MODEL, maxTokens: 8192 });
      assert.ok(!stored.includes(KEY)); check();
      await failure(await f.post('/api/ai-settings', { baseUrl: 'https://different.invalid/v1', model: MODEL }), 400, /重新填写/);
      assert.equal(f.storage.values.get(PWA_CONFIG_KEY), stored); check();
      const old = await f.post('/api/ai-settings', { baseUrl: BASE + '/alternate', model: 'deepseek-chat', apiKey: '' });
      assert.equal((await old.json()).maxTokens, 8192); check();
      f.storage.quota = true;
      await failure(await f.save({ apiKey: NEW_KEY, model: 'new-model' }), 500, /保存失败/);
      const still = await (await f.get()).json(); assert.equal(still.model, 'deepseek-chat'); assert.equal(still.configured, true);
      f.storage.quota = false; check();
      f.bridge.dispose();
      const restarted = fixture(f.storage);
      try { assert.deepEqual(await (await restarted.get()).json(), { configured: false, baseUrl: BASE + '/alternate', model: 'deepseek-chat', maxTokens: 8192 }); await failure(await restarted.chat(), 503); }
      finally { restarted.dispose(); } check();
    } finally { f.dispose(); }
  }
  {
    const memory = new MemoryStorage(); memory.values.set(PWA_CONFIG_KEY, '{PRIVATE_STORAGE_DETAIL');
    const f = fixture(memory);
    try {
      await failure(await f.get(), 500, /公开设置无法读取/); assert.equal(memory.writes.length, 0);
      await failure(await f.chat(), 500); assert.equal(f.calls.length, 0);
      assert.equal((await f.save()).status, 200); assert.equal((await (await f.get()).json()).configured, true); check();
    } finally { f.dispose(); }
    for (const raw of ['null', JSON.stringify({ version: 2, baseUrl: BASE, model: MODEL, maxTokens: 4096 }), JSON.stringify({ version: 1, baseUrl: BASE, model: MODEL, maxTokens: 4096, apiKey: KEY })]) {
      const storage = new MemoryStorage(); storage.values.set(PWA_CONFIG_KEY, raw); const bad = fixture(storage);
      try { await failure(await bad.get(), 500); assert.equal(storage.values.get(PWA_CONFIG_KEY), raw); assert.equal(storage.writes.length, 0); }
      finally { bad.dispose(); } check();
    }
  }
  {
    const f = fixture();
    try {
      for (const value of [{ baseUrl: 'http://localhost:8000' }, { baseUrl: 'http://127.0.0.1' }, { baseUrl: 'https://user:pass@example.invalid' },
        { baseUrl: BASE + '?key=x' }, { baseUrl: BASE + '#x' }, { model: 'bad model' }, { maxTokens: null }, { maxTokens: '4096' },
        { maxTokens: 4096.5 }, { maxTokens: 255 }, { maxTokens: 16385 }, { apiKey: 'bad key' }, { apiKey: null }, { apiKey: 'x'.repeat(4097) },
        { baseUrl: `https://provider.invalid/${KEY}` }, { model: `model-${KEY}` }]) {
        await failure(await f.save(value), 400); assert.equal(f.storage.writes.length, 0); check();
      }
      assert.equal(f.calls.length, 0);
      await f.save({ maxTokens: 8192 });
      f.setHandler(async call => {
        assert.equal(call.url, BASE + '/chat/completions');
        assert.equal((call.init.headers as Record<string, string>).Authorization, `Bearer ${KEY}`);
        const body = JSON.parse(call.init.body as string);
        assert.equal(body.model, MODEL); assert.equal(body.max_completion_tokens, 8192); assert.equal(body.reasoning_effort, undefined);
        assert.ok(!('max_tokens' in body)); assert.ok(!(call.init.body as string).includes('FAKE_PRIVATE_'));
        assert.ok(!(call.init.body as string).includes('birthInfo'));
        return sse();
      });
      for (const question of [TOPIC_PROMPTS.overview, TOPIC_PROMPTS.love, TOPIC_PROMPTS.career, TOPIC_PROMPTS.wealth, TOPIC_PROMPTS.health, TOPIC_PROMPTS.personality,
        originalPalacePrompt(chart.palaces[0]), originalSiHuaPrompt(chart, { starName: '天同', siHua: '禄', view: 'liunian' }), '今年事业咋样？请直接回答。']) {
        const response = await f.chat(question); assert.equal(await readInterpretationStream(response, () => {}), '模拟文化解读');
        const body = JSON.parse(f.calls.at(-1)!.init.body as string);
        assert.equal(body.messages.at(-1).content, question); check();
      }
      await f.post('/api/ai-settings', { baseUrl: BASE, model: 'deepseek-chat', maxTokens: 1600 });
      f.setHandler(async call => { const body = JSON.parse(call.init.body as string); assert.equal(body.max_tokens, 1600); assert.ok(!('max_completion_tokens' in body)); return sse(); });
      await readInterpretationStream(await f.chat(), () => {}); check();
      // Direct bridge input must still ignore caller URL/model/budget and preserve the current question.
      f.bridge.request('direct', 'chat', JSON.stringify({ messages: [{ role: 'user', content: '  direct original question  ', extra: KEY }], model: 'evil-model', baseUrl: 'https://evil.invalid', maxTokens: 16384 }));
      await flush(); assert.ok(f.eventBody('direct').includes('[DONE]'));
      const direct = JSON.parse(f.calls.at(-1)!.init.body as string);
      assert.equal(direct.messages[0].content, '  direct original question  '); assert.ok(!JSON.stringify(direct).includes(KEY)); check();
    } finally { f.dispose(); }
  }
  {
    const f = fixture();
    try {
      await f.save();
      f.setHandler(async () => { throw new TypeError(`PRIVATE_PROVIDER ${KEY} ${BASE}`); });
      const before = f.calls.length; await failure(await f.chat(), 502, /CORS.*网络.*HTTPS/); assert.equal(f.calls.length, before + 1); check();
      for (const status of [400, 401, 403, 404, 405, 429, 500]) {
        f.setHandler(async () => json({ error: { message: `PRIVATE_PROVIDER ${KEY}`, url: BASE } }, status));
        await failure(await f.chat(), status === 429 ? 429 : 502, new RegExp(`HTTP ${status}`)); check();
      }
      f.setHandler(async () => json({ choices: [{ message: { content: 'not stream' } }] }));
      await failure(await f.chat(), 502, /SSE.*不会猜测/); check();
      f.setHandler(async () => sse(delta('可见部分') + 'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n'));
      await assert.rejects(() => f.chat().then(response => readInterpretationStream(response, () => {})), /4096 token.*AI 设置/); check();
      f.setHandler(async () => sse('data: {"choices":[{"delta":{},"finish_reason":"content_filter"}]}\n\n'));
      await assert.rejects(() => f.chat().then(response => readInterpretationStream(response, () => {})), /安全策略/); check();
      f.setHandler(async () => sse(delta('incomplete')));
      await assert.rejects(() => f.chat().then(response => readInterpretationStream(response, () => {})), /结束标记/); check();
      f.setHandler(async () => sse('data: [DONE]\n\n'));
      await assert.rejects(() => f.chat().then(response => readInterpretationStream(response, () => {})), /可见解读/); check();
      f.setHandler(async () => sse(delta('普通前缀 ' + KEY.slice(0, 10)) + delta(KEY.slice(10) + ' 普通后缀🙂') + 'data: [DONE]\n\n'));
      const hidden = await readInterpretationStream(await f.chat(), () => {});
      assert.ok(!hidden.includes(KEY)); assert.ok(hidden.includes('密钥已隐藏')); assert.ok(hidden.includes('普通后缀🙂'));
      assert.ok(!JSON.stringify(f.events).includes(KEY)); check();
    } finally { f.dispose(); }
  }
  {
    const f = fixture();
    try {
      f.setHandler(async call => { assert.equal(call.url, BASE + '/models'); return json({ data: [
        { id: 'model-10' }, { id: 'model-2' }, { id: 'model-2' }, { id: KEY }, { id: `prefix-${KEY}` }, { id: 'bad id' }, { id: '中' }, { id: 123 }, { id: 'm'.repeat(129) },
      ] }); });
      assert.deepEqual(await (await f.post('/api/ai-models', { baseUrl: BASE, apiKey: KEY })).json(), { models: ['model-2', 'model-10'] });
      assert.equal(f.storage.writes.length, 0); assert.equal((await (await f.get()).json()).configured, false); check();
      await f.save();
      await failure(await f.post('/api/ai-models', { baseUrl: 'https://other.invalid' }), 400, /重新填写/); check();
      assert.deepEqual(await (await f.post('/api/ai-models', { baseUrl: BASE })).json(), { models: ['model-2', 'model-10'] }); check();
      f.setHandler(async () => json({ data: Array.from({ length: 2200 }, (_, index) => ({ id: `model-${2200 - index}` })) }));
      const ids = (await (await f.post('/api/ai-models', { baseUrl: BASE })).json()).models;
      assert.equal(ids.length, 2000); assert.equal(ids[0], 'model-1'); assert.equal(ids[1999], 'model-2000'); check();
      for (const response of [new Response('PRIVATE_PROVIDER', { headers: { 'content-type': 'text/plain' } }), json({ data: [] }), json({ data: {} }),
        new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': '1048577' } }),
        new Response('x'.repeat(1048577), { headers: { 'content-type': 'application/json' } })]) {
        f.setHandler(async () => response); await failure(await f.post('/api/ai-models', { baseUrl: BASE }), 502); check();
      }
    } finally { f.dispose(); }
  }
  {
    const f = fixture();
    const pending: ReturnType<typeof deferred<Response>>[] = [];
    try {
      await f.save(); f.setHandler(async () => { const entry = deferred<Response>(); pending.push(entry); return entry.promise; });
      const firstAbort = new AbortController(), secondAbort = new AbortController();
      const first = f.chat('first', firstAbort.signal).catch(error => error);
      const second = f.chat('second', secondAbort.signal).catch(error => error);
      await flush(); assert.equal(f.calls.length, 2);
      await failure(await f.chat('third'), 429); assert.equal(f.calls.length, 2); check();
      firstAbort.abort(); assert.equal((await first).name, 'AbortError'); await flush();
      const lateBefore = f.events.length;
      let lateCancelled = false;
      pending[0].resolve(new Response(new ReadableStream({ cancel() { lateCancelled = true; } }), { headers: { 'content-type': 'text/event-stream' } }));
      await flush(); assert.equal(f.events.length, lateBefore); assert.equal(lateCancelled, true); check();
      const third = f.chat('slot-reused'); await flush(); assert.equal(f.calls.length, 3); pending[2].resolve(sse());
      assert.equal(await readInterpretationStream(await third, () => {}), '模拟文化解读'); check();
      // An explicit Key change cancels the other pending request and completes it, rather than waiting 135s.
      await f.save({ apiKey: NEW_KEY }); await failure(await second, 499, /设置已改变/);
      assert.equal(f.calls[1].init.signal!.aborted, true); check();
      pending[1].resolve(sse(delta('LATE_KEY_RESULT') + 'data: [DONE]\n\n')); await flush();
      assert.ok(!JSON.stringify(f.events).includes('LATE_KEY_RESULT')); check();
      f.setHandler(async () => sse()); const final = await f.chat('new key');
      assert.equal((f.calls.at(-1)!.init.headers as Record<string, string>).Authorization, `Bearer ${NEW_KEY}`);
      await readInterpretationStream(final, () => {}); check();
    } finally { f.dispose(); }
  }
  {
    const clock = new FakeClock(); clock.install(); const f = fixture();
    try {
      await f.save();
      f.setHandler(async () => new Promise<Response>(() => {}));
      const timed = f.chat(); await flush(); clock.fire(120000); await failure(await timed, 504, /超时/);
      assert.equal(f.calls[0].init.signal!.aborted, true); await flush(); check();
      const metadata = f.post('/api/ai-models', { baseUrl: BASE }); await flush(); clock.fire(20000); await failure(await metadata, 504, /超时/); check();
      let cancelled = false;
      f.setHandler(async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(encoder.encode(delta('pending text'))); }, cancel() { cancelled = true; } }), { headers: { 'content-type': 'text/event-stream' } }));
      const streaming = readInterpretationStream(await f.chat(), () => {}).catch(error => error);
      await flush(); clock.fire(120000); assert.match((await streaming).message, /超时/); assert.equal(cancelled, true); check();
      f.setHandler(async () => sse()); assert.equal(await readInterpretationStream(await f.chat(), () => {}), '模拟文化解读'); check();
    } finally { f.dispose(); clock.restore(); }
  }
  {
    const f = fixture();
    try {
      await f.save(); f.setHandler(async () => new Promise<Response>(() => {}));
      for (let i = 0; i < 9; i++) f.bridge.request(`bound-${i}`, 'chat', JSON.stringify({ messages: [{ role: 'user', content: 'bounded' }] }));
      assert.equal(f.events.find(event => event.id === 'bound-8' && event.type === 'headers')?.type, 'headers');
      assert.match(f.eventBody('bound-8'), /请求较多/); await flush(); assert.equal(f.calls.length, 2); check();
      const before = f.events.length; f.bridge.dispose(); await flush(); assert.equal(f.events.length, before);
      f.bridge.request('after-dispose', 'settings:get', '{}'); await flush(); assert.equal(f.events.length, before); check();
    } finally { f.dispose(); }
  }
  for (const ending of ['\n', '\r\n', '\r']) {
    const source = (delta('中文𠮷🙂') + 'data: {"choices":[{"delta":{"reasoning_content":"PRIVATE_PROVIDER","text":"兼容"}}]}\n\n' + 'data: {"choices":[{"text":"旧式"}]}\n\ndata: [DONE]\n\n').replaceAll('\n', ending);
    const bytes = encoder.encode(source);
    for (let split = 0; split <= bytes.length; split++) { assert.equal(parseSource(source, split), '中文𠮷🙂兼容旧式'); check(); }
    let result = ''; const parser = new ProviderSSEParser({ maxTokens: 4096, onText: text => { result += text; } });
    for (const byte of bytes) parser.push(Uint8Array.of(byte)); parser.finish(); assert.equal(result, '中文𠮷🙂兼容旧式'); check();
  }
  assert.equal(parseSource(': heartbeat\n\ndata: {"choices":\ndata: [{"delta":{"content":"多行"}}]}\n\ndata:[DONE]\n\n'), '多行'); check();
  for (const source of ['data: [DONE]\n\n', delta('partial'), 'data: broken\n\n', 'data: {"error":"PRIVATE_PROVIDER"}\n\n', 'data: {"choices":[{"delta":{"content":[]}}]}\n\n',
    'data: ' + 'x'.repeat(MAX_PROVIDER_EVENT_BYTES + 1) + '\n\n', ':' + 'x'.repeat(MAX_PROVIDER_BUFFER_BYTES),
    delta('x'.repeat(60000)).repeat(5) + 'data: [DONE]\n\n']) {
    assert.throws(() => parseSource(source)); check();
  }
  const prefix = '{"choices":[{"delta":{"content":"', suffix = '"}}]}';
  const exact = MAX_PROVIDER_EVENT_BYTES - encoder.encode(prefix + suffix).byteLength;
  assert.equal(parseSource(`data: ${prefix}${'a'.repeat(exact)}${suffix}\n\ndata: [DONE]\n\n`).length, exact); check();
  assert.equal(parseSource(delta('a'.repeat(60000)).repeat(4) + delta('a'.repeat(16000)) + 'data: [DONE]\n\n').length, MAX_PROVIDER_OUTPUT_CHARS); check();
  const invalid = new ProviderSSEParser({ maxTokens: 4096, onText: () => {} });
  assert.throws(() => invalid.push(Uint8Array.of(0xc3, 0x28, 0x0a)), /UTF-8/); check();
  console.log(`PWA browser backend regressions passed (${count} cases; fake storage/fetch/streams only). Real Safari/provider CORS is not verified.`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
