import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';

const source = readFileSync(new URL('../ios/Resources/web-bootstrap.js', import.meta.url), 'utf8');
const charts = 'ziwei-saved-charts-v1';
const preferences = 'ziwei-ui-preferences-v1';
const allowed = new Set([charts, preferences]);
const clone = value => JSON.parse(JSON.stringify(value));

/** Fake private file survives VM/document recreation. No WK/browser storage/network is touched. */
function setup({ disk = new Map(), promptOverride, promptMissing = false, webkitMissing = false, fixedStorage = false } = {}) {
  const operations = [], messages = [];
  let originalStorageReads = 0;
  const host = { TextEncoder, DOMException };
  host.window = host;
  Object.defineProperty(host, 'localStorage', { configurable: !fixedStorage, get() { originalStorageReads++; throw new Error('Original custom-scheme localStorage must never be accessed'); } });
  if (!promptMissing) host.prompt = (name, text) => {
    assert.equal(name, '__ZIWEI_LOCAL_STORAGE_V1__');
    const input = JSON.parse(text); operations.push(clone(input));
    if (promptOverride) return promptOverride(input, disk);
    let value;
    switch (input.operation) {
      case 'get': value = allowed.has(input.key) ? disk.get(input.key) ?? null : null; break;
      case 'set':
        if (!allowed.has(input.key) || typeof input.value !== 'string' || Buffer.byteLength(input.value, 'utf8') > 256 * 1024) return JSON.stringify({ ok: false, error: '模拟静态存储限制' });
        disk.set(input.key, input.value); break;
      case 'remove': if (allowed.has(input.key)) disk.delete(input.key); break;
      case 'keys': value = [...disk.keys()].filter(key => allowed.has(key)).sort(); break;
      default: return JSON.stringify({ ok: false, error: '模拟无效请求' });
    }
    return JSON.stringify({ ok: true, ...(value !== undefined ? { value } : {}) });
  };
  if (!webkitMissing) host.webkit = { messageHandlers: { ziweinative: { postMessage(value) { messages.push(clone(value)); } } } };
  const context = vm.createContext(host);
  let installError;
  try { vm.runInContext(source, context, { filename: 'web-bootstrap.js' }); } catch (error) { installError = error; }
  return { host, context, disk, operations, messages, installError, get originalStorageReads() { return originalStorageReads; } };
}

const sample = JSON.stringify({ version: 1, activeId: 'fake-chart', records: [{ id: 'fake-chart', title: 'FAKE_SAMPLE',
  birthInfo: { year: 1990, month: 6, day: 15, hour: 4, gender: 'female' },
  formData: { name: 'FAKE_SAMPLE', year: '1990', month: '06', day: '15', clockHour: '08', clockMinute: '05', unknownTime: false, province: '', city: '', longitude: 120, gender: 'female' },
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }] });

test('bootstrap replaces custom-scheme storage without invoking its original getter or writing on reads', () => {
  const f = setup(); assert.equal(f.installError, undefined); assert.equal(f.originalStorageReads, 0);
  assert.equal(f.host.__ziweiLocalStorageReady, true);
  assert.equal(f.host.localStorage.getItem(charts), null);
  assert.equal(f.host.localStorage.length, 0);
  assert.equal(f.host.localStorage.key(0), null);
  assert.deepEqual(f.operations.map(item => item.operation), ['get', 'keys', 'keys']);
  assert.equal(f.disk.size, 0); assert.equal(f.originalStorageReads, 0);
});

test('saved v1 schema and padded raw fields survive a new document, with no migration or clock reconstruction', () => {
  const f = setup(); f.host.localStorage.setItem(charts, sample);
  assert.equal(f.host.localStorage.getItem(charts), sample);
  const next = setup({ disk: f.disk });
  assert.equal(next.host.localStorage.getItem(charts), sample);
  assert.equal(next.operations.some(item => item.operation === 'set'), false);
  const raw = JSON.parse(next.host.localStorage.getItem(charts)).records[0].formData;
  assert.equal(raw.month, '06'); assert.equal(raw.clockHour, '08'); assert.equal(raw.clockMinute, '05');
  assert.equal(next.originalStorageReads, 0);
});

test('both allowlisted records support key/length/remove/clear; clear never touches native AI configuration', () => {
  const f = setup(); const privateConfig = Object.freeze({ apiKey: 'synthetic-native-only-not-a-real-key' });
  f.host.localStorage.setItem(charts, sample); f.host.localStorage.setItem(preferences, '{"appearance":"dark"}');
  assert.equal(f.host.localStorage.length, 2);
  assert.deepEqual([f.host.localStorage.key(0), f.host.localStorage.key(1)].sort(), [charts, preferences].sort());
  assert.equal(f.host.localStorage.key(-1), null); assert.equal(f.host.localStorage.key(99), null);
  f.host.localStorage.removeItem(charts); assert.equal(f.host.localStorage.length, 1);
  f.host.localStorage.setItem(charts, sample); f.host.localStorage.clear();
  assert.equal(f.disk.size, 0); assert.equal(f.host.localStorage.length, 0);
  assert.equal(privateConfig.apiKey, 'synthetic-native-only-not-a-real-key');
  assert.ok(f.operations.filter(item => item.operation === 'remove').every(item => allowed.has(item.key)));
});

test('API keys/unknown keys cannot be persisted; unknown get returns null and values use Storage string coercion', () => {
  const f = setup();
  for (const key of ['apiKey', 'AI_API_KEY', 'ai-config.json', '__proto__', 'unknown']) {
    assert.throws(() => f.host.localStorage.setItem(key, 'synthetic-only'), { name: 'SecurityError' });
    assert.equal(f.host.localStorage.getItem(key), null);
  }
  assert.equal(f.operations.some(item => item.operation === 'set'), false);
  f.host.localStorage.setItem(preferences, 123);
  assert.equal(f.host.localStorage.getItem(preferences), '123');
  assert.throws(() => f.host.localStorage.getItem(), { name: 'TypeError' });
  assert.throws(() => f.host.localStorage.setItem(charts), { name: 'TypeError' });
});

test('quota is checked in UTF8 bytes and is not a character-count or in-memory fallback', () => {
  const f = setup();
  f.host.localStorage.setItem(preferences, 'a'.repeat(256 * 1024));
  assert.equal(f.disk.get(preferences).length, 256 * 1024);
  const writes = f.operations.filter(item => item.operation === 'set').length;
  assert.throws(() => f.host.localStorage.setItem(preferences, '中'.repeat(100000)), { name: 'QuotaExceededError' });
  assert.equal(f.operations.filter(item => item.operation === 'set').length, writes);
  assert.equal(f.disk.get(preferences).length, 256 * 1024);
});

test('native read/write errors fail closed without clearing a corrupt file or pretending success', () => {
  const disk = new Map([[charts, sample]]);
  const f = setup({ disk, promptOverride() { return JSON.stringify({ ok: false, error: 'simulated-sensitive-provider-body-must-not-be-echoed' }); } });
  for (const action of [() => f.host.localStorage.getItem(charts), () => f.host.localStorage.setItem(charts, 'replacement'), () => f.host.localStorage.removeItem(charts), () => f.host.localStorage.clear(), () => f.host.localStorage.length]) {
    assert.throws(action, error => error.name === 'UnknownError' && !error.message.includes('simulated-sensitive'));
  }
  assert.equal(disk.get(charts), sample);
  assert.equal(f.originalStorageReads, 0);
});

test('missing/invalid prompt responses throw, never default to an empty or volatile store', () => {
  const missing = setup({ promptMissing: true });
  assert.throws(() => missing.host.localStorage.getItem(charts), { name: 'UnknownError' });
  for (const reply of [null, undefined, 'not JSON', '{}', '{"ok":false}', '{"ok":true,"value":123}']) {
    const f = setup({ promptOverride() { return reply; } });
    assert.throws(() => f.host.localStorage.getItem(charts), { name: 'UnknownError' });
  }
  const raised = setup({ promptOverride() { throw new Error('native prompt failed'); } });
  assert.throws(() => raised.host.localStorage.setItem(charts, sample), { name: 'UnknownError' });
  assert.equal(raised.disk.size, 0);
});

test('malformed key lists cannot make clear remove unapproved keys', () => {
  for (const keys of [['apiKey'], [charts, charts], [charts, preferences, 'extra'], 'not an array']) {
    const f = setup({ promptOverride(input) { assert.equal(input.operation, 'keys'); return JSON.stringify({ ok: true, value: keys }); } });
    assert.throws(() => f.host.localStorage.clear(), { name: 'UnknownError' });
    assert.deepEqual(f.operations.map(item => item.operation), ['keys']);
  }
});

test('if the storage property cannot be replaced, bootstrap readiness remains false and no original getter is read', () => {
  const f = setup({ fixedStorage: true });
  assert.ok(f.installError); assert.equal(f.host.__ziweiLocalStorageReady, false);
  assert.equal(f.originalStorageReads, 0); assert.equal(f.disk.size, 0);
});

test('installed public interfaces are readonly and expose no programmatic exit or credential getter', () => {
  const f = setup();
  assert.equal(Object.isFrozen(f.host.localStorage), true); assert.equal(Object.isFrozen(f.host.ZiweiNative), true);
  assert.deepEqual(Object.keys(f.host.ZiweiNative).sort(), ['appearance', 'cancel', 'haptic', 'request']);
  assert.equal(f.host.ZiweiNative.closeApp, undefined);
  assert.throws(() => vm.runInContext('"use strict"; window.localStorage = {};', f.context), /read only|readonly|Cannot assign|getter/i);
  assert.throws(() => vm.runInContext('"use strict"; window.ZiweiNative = {};', f.context), /read only|readonly|Cannot assign|getter/i);
});

test('request/cancel/UI commands map exactly to the restricted WebKit envelope without touching storage', () => {
  const f = setup();
  f.host.ZiweiNative.request('request-1', 'settings:get', '{}');
  f.host.ZiweiNative.request('request-2', 'settings:save', '{"baseUrl":"https://example.invalid/v1","apiKey":"fake-only"}');
  f.host.ZiweiNative.request('request-3', 'models', '{"baseUrl":"https://example.invalid/v1"}');
  f.host.ZiweiNative.request('request-4', 'chat', '{"messages":[]}');
  f.host.ZiweiNative.cancel('request-4'); f.host.ZiweiNative.appearance('dark'); f.host.ZiweiNative.haptic('success');
  assert.deepEqual(f.messages, [
    { kind: 'request', id: 'request-1', action: 'settings:get', payload: '{}' },
    { kind: 'request', id: 'request-2', action: 'settings:save', payload: '{"baseUrl":"https://example.invalid/v1","apiKey":"fake-only"}' },
    { kind: 'request', id: 'request-3', action: 'models', payload: '{"baseUrl":"https://example.invalid/v1"}' },
    { kind: 'request', id: 'request-4', action: 'chat', payload: '{"messages":[]}' },
    { kind: 'cancel', id: 'request-4' }, { kind: 'appearance', value: 'dark' }, { kind: 'haptic', value: 'success' }
  ]);
  assert.equal(f.operations.length, 0);
});

test('invalid actions, IDs, oversized UTF8 payloads and unsupported UI values never reach WebKit', () => {
  const f = setup();
  for (const id of ['', 'a'.repeat(65), '中文', '../key/path', 'a\nb']) assert.throws(() => f.host.ZiweiNative.request(id, 'chat', '{}'));
  for (const action of ['readFile', 'closeApp', 'fetch', 'settings:delete']) assert.throws(() => f.host.ZiweiNative.request('ok', action, '{}'));
  assert.throws(() => f.host.ZiweiNative.request('ok', 'models', {}));
  assert.throws(() => f.host.ZiweiNative.request('ok', 'models', '中'.repeat(3000)), { name: 'QuotaExceededError' });
  assert.throws(() => f.host.ZiweiNative.request('ok', 'chat', 'a'.repeat(128 * 1024 + 1)), { name: 'QuotaExceededError' });
  assert.throws(() => f.host.ZiweiNative.cancel('bad/id'));
  assert.throws(() => f.host.ZiweiNative.appearance('remote-css'));
  assert.throws(() => f.host.ZiweiNative.haptic('arbitrary-command'));
  assert.equal(f.messages.length, 0);
  const missing = setup({ webkitMissing: true });
  assert.throws(() => missing.host.ZiweiNative.request('ok', 'settings:get', '{}'), { name: 'InvalidStateError' });
});

test('entire UTF8 JSON base64 events and already-converted SSE reach the fetch-adapter callback unchanged', () => {
  const f = setup(); const events = [];
  f.host.__ziweiNativeDispatch = encoded => events.push(JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')));
  f.host.ZiweiNative.request('fake-chat', 'chat', '{"messages":[]}');
  const request = f.messages[0]; assert.equal(request.id, 'fake-chat');
  const sse = 'data: {"delta":{"text":"中文🙂"}}\n\ndata: [DONE]\n\n';
  for (const event of [{ id: request.id, type: 'headers', status: 200, contentType: 'text/event-stream; charset=utf-8' }, { id: request.id, type: 'chunk', body: sse }, { id: request.id, type: 'end' }]) {
    f.host.__ziweiNativeDispatch(Buffer.from(JSON.stringify(event), 'utf8').toString('base64'));
  }
  assert.equal(events[1].body, sse); assert.equal(events[0].status, 200); assert.equal(events[2].type, 'end');
  assert.equal(f.operations.length, 0);
});

test('DEBUG WK smoke JavaScript parses as an async function; sample/report code is compile-time DEBUG-only', () => {
  const swift = readFileSync(new URL('../ios/App/WebContainer.swift', import.meta.url), 'utf8');
  const start = swift.indexOf('private extension WebContainer');
  assert.ok(start > swift.indexOf('#if DEBUG'));
  const match = swift.slice(start).match(/let script = #"""\n([\s\S]*?)\n\s*"""#/);
  assert.ok(match);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  assert.doesNotThrow(() => new AsyncFunction('phase', match[1]));
  assert.ok(swift.slice(start).includes('CI_SAMPLE'));
  assert.ok(swift.trimEnd().endsWith('#endif'));
});
