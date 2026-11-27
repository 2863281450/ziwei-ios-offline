import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';
import { STATIC_FILES, transformPwaSource } from '../tools/build-pwa.mjs';

const source = readFileSync(new URL('./service-worker.js', import.meta.url), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));
class FakeCache {
  entries = new Map();
  writes = [];
  constructor(fetcher) { this.fetcher = fetcher; }
  async addAll(requests) {
    for (const request of requests) {
      const response = await this.fetcher(request);
      if (!response.ok) throw new Error('Fake precache failed');
      await this.put(request, response);
    }
  }
  async put(input, response) {
    const key = typeof input === 'string' ? input : input.url;
    this.writes.push(key); this.entries.set(key, response.clone());
  }
  async match(input) {
    const key = typeof input === 'string' ? input : input.url;
    return this.entries.get(key)?.clone();
  }
}
function worker({ scope = 'https://fake.github.io/ziwei-ios-offline/', buildID = 'fake-build-a', shared = new Map(), network, optionalIcons = [] } = {}) {
  const listeners = new Map(), fetched = [], deleted = [];
  let offline = false, skipWaiting = 0, claim = 0;
  const fetcher = async request => {
    fetched.push(request);
    if (offline) throw new Error('Fake offline');
    return network ? network(request) : new Response(`PUBLIC_STATIC:${request.url}`, { status: 200 });
  };
  const caches = {
    async open(name) { if (!shared.has(name)) shared.set(name, new FakeCache(fetcher)); return shared.get(name); },
    async keys() { return [...shared.keys()]; },
    async delete(name) { deleted.push(name); return shared.delete(name); }
  };
  const self = { registration: { scope }, clients: { claim() { claim++; } }, skipWaiting() { skipWaiting++; },
    addEventListener(name, callback) { listeners.set(name, callback); } };
  const builtSource = source.replaceAll('__ZIWEI_BUILD_HASH__', buildID).replace('/*__ZIWEI_OPTIONAL_ICONS__*/[]', JSON.stringify(optionalIcons));
  vm.runInNewContext(builtSource, { self, caches, fetch: fetcher, URL, Request, Response }, { filename: 'service-worker.js' });
  const lifecycle = async name => {
    let pending;
    listeners.get(name)({ waitUntil(promise) { pending = promise; } });
    assert.ok(pending); await pending;
  };
  const request = (url, { mode = 'cors', method = 'GET', headers = {} } = {}) => {
    let response;
    listeners.get('fetch')({ request: { url: new URL(url, scope).href, mode, method, headers: new Headers(headers) }, respondWith(promise) { response = promise; } });
    return { intercepted: response !== undefined, response };
  };
  const prefix = `ziwei-pwa-${encodeURIComponent(new URL(scope).pathname)}-`;
  const name = prefix + buildID;
  return { scope, name, prefix, shared, deleted, fetched, listeners, install: () => lifecycle('install'), activate: () => lifecycle('activate'), request,
    offline() { offline = true; }, get skipWaiting() { return skipWaiting; }, get claim() { return claim; },
    cache() { return shared.get(name); } };
}

test('precache is an exact public whitelist under the GitHub Pages repo scope, not root or user/API data', async () => {
  const f = worker(); await f.install();
  assert.deepEqual([...f.cache().entries.keys()].sort(), STATIC_FILES.map(file => new URL(file, f.scope).href).sort());
  assert.ok(f.fetched.every(request => request.credentials === 'omit' && request.redirect === 'error' && !request.headers.has('Authorization')));
  assert.equal(f.skipWaiting, 0); assert.equal(f.claim, 0);
  assert.ok(!f.cache().writes.some(url => /api|key|chart/i.test(new URL(url).pathname.replace('ziwei-ios-offline', ''))));
});

test('scope works at any nested repo path and static build list stays synchronized with the build script', async () => {
  const f = worker({ scope: 'https://fake.github.io/nested/another-repo/' }); await f.install();
  assert.ok([...f.cache().entries.keys()].every(url => url.startsWith(f.scope)));
  const match = source.match(/const STATIC_FILES = Object\.freeze\((\[[\s\S]*?\])\);/);
  assert.ok(match);
  assert.deepEqual(clone(vm.runInNewContext(match[1])), [...STATIC_FILES]);
  assert.equal(f.request('https://fake.github.io/app.js').intercepted, false);
  assert.equal(f.request('https://fake.github.io/nested/another-repo-evil/app.js').intercepted, false);
});

test('true-size install icons are public PNGs and only their explicit static URLs are added to precache', async () => {
  for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) {
    const data = readFileSync(new URL(`./icons/${name}`, import.meta.url));
    assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(data.readUInt32BE(16), size); assert.equal(data.readUInt32BE(20), size);
  }
  const icons = ['icon-192.png', 'icon-512.png'];
  const f = worker({ optionalIcons: icons }); await f.install();
  assert.equal(f.cache().entries.size, STATIC_FILES.length + icons.length);
  for (const name of icons) assert.ok(f.cache().entries.has(new URL(name, f.scope).href));
  assert.equal(f.request('icons/user-photo.png').intercepted, false);
});

test('activate deletes only this repo app old static caches, preserving sibling/origin caches and all storage', async () => {
  const f = worker(); await f.install();
  f.shared.set(f.prefix + 'old-build', new FakeCache(() => { throw new Error('unused'); }));
  f.shared.set('ziwei-pwa-other-repo-old', new FakeCache(() => { throw new Error('unused'); }));
  f.shared.set('unrelated-origin-app-cache', new FakeCache(() => { throw new Error('unused'); }));
  await f.activate();
  assert.deepEqual(f.deleted, [f.prefix + 'old-build']);
  assert.ok(f.shared.has(f.name)); assert.ok(f.shared.has('ziwei-pwa-other-repo-old')); assert.ok(f.shared.has('unrelated-origin-app-cache'));
  assert.equal(f.skipWaiting, 0); assert.equal(f.claim, 0);
  assert.ok(!source.includes('localStorage.clear')); assert.equal(f.listeners.has('message'), false);
});

test('offline static files use the existing cache, without provider or private fetches', async () => {
  const f = worker(); await f.install(); const before = f.fetched.length; f.offline();
  for (const file of STATIC_FILES) {
    const result = f.request(file); assert.equal(result.intercepted, true);
    assert.match(await (await result.response).text(), /PUBLIC_STATIC/);
  }
  assert.equal(f.fetched.length, before);
});

test('requests carrying credentials, API paths, query-bearing assets, non-GET, unknown data and other origins are not intercepted', async () => {
  const f = worker(); await f.install(); const before = f.fetched.length;
  const cases = [
    ['app.js', { headers: { Authorization: 'Bearer fake-only' } }],
    ['app.css', { headers: { 'Proxy-Authorization': 'fake-only' } }],
    ['api/interpret', {}], ['api/ai-models', {}], ['api/ai-settings', { mode: 'navigate' }],
    ['api', { mode: 'navigate' }], ['app.js?apiKey=fake-only', {}], ['app.js', { method: 'POST' }],
    ['my-private-chart.json', {}], ['https://provider.invalid/v1/models', {}],
    ['https://provider.invalid/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer fake-only' } }],
    ['https://fake.github.io/another-app/', { mode: 'navigate' }], ['http://fake.github.io/ziwei-ios-offline/app.js', {}]
  ];
  for (const [url, options] of cases) assert.equal(f.request(url, options).intercepted, false, url);
  assert.equal(f.fetched.length, before);
  assert.equal(f.cache().entries.size, STATIC_FILES.length);
});

test('navigation falls back offline only in this scope, redirects nested paths to the relative-asset root, and never caches navigation payloads', async () => {
  const f = worker(); await f.install(); f.offline();
  const root = f.request('./', { mode: 'navigate' });
  assert.match(await (await root.response).text(), /PUBLIC_STATIC.*index\.html/);
  const deep = await f.request('nested/page?private=fake-only', { mode: 'navigate' }).response;
  assert.equal(deep.status, 302); assert.equal(deep.headers.get('location'), f.scope);
  assert.equal(f.cache().entries.size, STATIC_FILES.length);
  assert.ok([...f.cache().entries.keys()].every(url => !url.includes('?')));
  const unprepared = worker(); unprepared.offline();
  const response = await unprepared.request('./', { mode: 'navigate' }).response;
  assert.equal(response.status, 503); assert.match(await response.text(), /联网/);
});

test('online navigation responses are returned but never overwrite static index or store user query data', async () => {
  const f = worker({ network(request) { return new Response(request.mode === 'navigate' ? 'FAKE_USER_NAVIGATION_CONTENT' : 'STATIC_INDEX'); } });
  await f.install();
  const before = await (await f.cache().match(new URL('index.html', f.scope).href)).text();
  const response = await f.request('./?draft=fake-only', { mode: 'navigate' }).response;
  assert.equal(await response.text(), 'FAKE_USER_NAVIGATION_CONTENT');
  assert.equal(await (await f.cache().match(new URL('index.html', f.scope).href)).text(), before);
  assert.ok(!f.cache().writes.some(key => key.includes('?')));
});

test('static cache misses use omitted credentials and redirect:error, caching only successful nonopaque responses', async () => {
  const f = worker(); await f.install();
  const url = new URL('app.js', f.scope).href; f.cache().entries.delete(url);
  const response = await f.request('app.js').response; assert.equal(response.status, 200);
  assert.equal(f.fetched.at(-1).credentials, 'omit'); assert.equal(f.fetched.at(-1).redirect, 'error'); assert.ok(f.cache().entries.has(url));
  const bad = worker({ network() { return new Response('not available', { status: 502 }); } });
  const result = await bad.request('app.js').response; assert.equal(result.status, 502); assert.equal(bad.cache().entries.size, 0);
  const opaque = worker({ network() { const value = new Response('untrusted'); Object.defineProperty(value, 'type', { value: 'opaque' }); return value; } });
  await opaque.request('app.js').response; assert.equal(opaque.cache().entries.size, 0);
});

test('new installs cannot force takeover/reload or clear a live old build until normal activation', async () => {
  const first = worker({ buildID: 'old' }); await first.install();
  const next = worker({ buildID: 'new', shared: first.shared }); await next.install();
  assert.ok(first.shared.has(first.name)); assert.ok(first.shared.has(next.name));
  assert.equal(next.deleted.length, 0); assert.equal(next.skipWaiting, 0); assert.equal(next.claim, 0);
  await next.activate(); assert.equal(first.shared.has(first.name), false); assert.ok(first.shared.has(next.name));
});

test('failed new precache deletes only its partial build and leaves the working old cache intact', async () => {
  const old = worker({ buildID: 'old' }); await old.install();
  const next = worker({ buildID: 'broken', shared: old.shared, network(request) {
    if (request.url.endsWith('/app.css')) throw new Error('Fake unavailable asset');
    return new Response('partial-static');
  } });
  await assert.rejects(next.install(), /unavailable/);
  assert.ok(old.shared.has(old.name)); assert.equal(old.shared.has(next.name), false);
  assert.deepEqual(next.deleted, [next.name]); assert.equal(next.skipWaiting, 0);
});

const nativeFile = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
test('build-only UI conversion removes false native storage/HTTP claims while keeping native source unchanged', () => {
  for (const file of ['web/ios/IosSettings.tsx', 'web/ios/App.tsx', 'web/ios/IosLibrary.tsx', 'web/native-api.ts']) {
    const original = nativeFile(file); const converted = transformPwaSource(file, original);
    assert.notEqual(converted, original);
    assert.equal(nativeFile(file), original, 'Transformer must never rewrite the shared Native source');
    assert.ok(!converted.includes('Keychain 加密')); assert.ok(!converted.includes('此设备加密保存'));
    assert.ok(!converted.includes('卸载应用')); assert.ok(!converted.includes('本机 HTTP'));
    assert.ok(!converted.includes('iPhone 离线独立版'));
  }
  const settings = transformPwaSource('IosSettings.tsx', nativeFile('web/ios/IosSettings.tsx'));
  assert.ok(settings.includes("url.protocol === 'https:'")); assert.ok(!settings.includes('loopback'));
  assert.ok(settings.includes('CORS')); assert.ok(settings.includes('不写入磁盘'));
  assert.ok(settings.includes("state.configured ? '本次已应用'"));
  assert.throws(() => transformPwaSource('IosSettings.tsx', 'changed upstream contract'), /contract changed/);
});

test('PWA BFCache refreshes only AI state and clears typed key without remounting or resetting chart drafts', () => {
  const settings = transformPwaSource('IosSettings.tsx', nativeFile('web/ios/IosSettings.tsx'));
  const app = transformPwaSource('App.tsx', nativeFile('web/ios/App.tsx'));
  const entry = nativeFile('pwa/main.tsx');
  assert.ok(settings.includes("controller.setActive(false); controller.changeKey('')"));
  assert.ok(settings.includes('} else void load();'));
  assert.ok(settings.includes("window.addEventListener('ziwei-browser-resume', resume)"));
  assert.ok(app.includes('setSettingsRevision(value => value + 1)'));
  assert.ok(app.includes('命盘草稿仍保留'));
  assert.ok(!entry.includes('window.location.reload')); assert.ok(!entry.includes('.unmount('));
  assert.ok(!/window\.ZiweiNative\s*=/.test(entry));
  assert.ok(entry.includes('epoch !== transportEpoch')); assert.ok(entry.includes('client?.dispose(); bridge.dispose();'));
  assert.ok(entry.includes('if (!event.persisted) return;'));
});

test('build creates only relative public site assets and explicit secure CSP/manifest/no credentials packaging', () => {
  const build = nativeFile('tools/build-pwa.mjs');
  assert.ok(build.includes("'build/pwa-site'"));
  assert.ok(build.includes('start_url: \'./\'')); assert.ok(build.includes('scope: \'./\''));
  for (const resource of ['app.js', 'app.css', 'manifest.webmanifest', 'icon-1024.png', 'apple-touch-icon.png']) assert.ok(build.includes(`./${resource}`));
  assert.ok(build.includes("connect-src 'self' https:")); assert.ok(build.includes("base-uri 'none'"));
  assert.ok(build.includes('viewport-fit=cover')); assert.ok(build.includes("display: 'standalone'"));
  assert.ok(build.includes("hash.update(worker)")); assert.ok(build.includes("hash.update(await fs.readFile(path.join(output, file)))"));
  assert.ok(build.includes("path.join(output, 'licenses'")); assert.ok(build.includes('Private/native/server input blocked'));
});
