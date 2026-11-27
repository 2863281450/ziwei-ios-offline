/* Main-frame WKUserScript, injected at document start. No network, credentials, or memory fallback.
 * The fixed prompt is handled synchronously by WKUIDelegate, never displayed as a user prompt.
 * Native persists only the two allowlisted public records in an atomic protected private file.
 */
(function () {
  'use strict';
  const STORAGE_PROMPT = '__ZIWEI_LOCAL_STORAGE_V1__';
  const KEYS = Object.freeze(['ziwei-saved-charts-v1', 'ziwei-ui-preferences-v1']);
  const nativePrompt = typeof window.prompt === 'function' ? window.prompt.bind(window) : null;
  const encoder = new TextEncoder();
  const limit = 256 * 1024;
  let storageInstalled = false;
  Object.defineProperty(window, '__ziweiLocalStorageReady', { get: function () { return storageInstalled; }, configurable: false });
  function failure(name) {
    return new DOMException('无法读写本机资料，已有资料不会被重置。请保留应用数据并重试。', name || 'UnknownError');
  }
  function rpc(input) {
    if (!nativePrompt) throw failure();
    let reply;
    try { reply = JSON.parse(nativePrompt(STORAGE_PROMPT, JSON.stringify(input))); }
    catch (_) { throw failure(); }
    if (!reply || typeof reply !== 'object' || reply.ok !== true) throw failure();
    return reply.value;
  }
  function keys() {
    const result = rpc({ operation: 'keys' });
    if (!Array.isArray(result) || result.length > KEYS.length || new Set(result).size !== result.length
      || result.some(function (key) { return typeof key !== 'string' || !KEYS.includes(key); })) throw failure();
    return result;
  }
  const storage = Object.create(null);
  Object.defineProperties(storage, {
    getItem: { value: function (key) {
      if (arguments.length < 1) throw new TypeError('getItem requires a key');
      const value = rpc({ operation: 'get', key: String(key) });
      if (value !== null && typeof value !== 'string') throw failure();
      return value;
    } },
    setItem: { value: function (key, value) {
      if (arguments.length < 2) throw new TypeError('setItem requires key and value');
      key = String(key); value = String(value);
      if (!KEYS.includes(key)) throw new DOMException('仅允许保存本机命盘与外观设置。', 'SecurityError');
      if (encoder.encode(value).byteLength > limit) throw new DOMException('本机资料超过单项存储上限。', 'QuotaExceededError');
      rpc({ operation: 'set', key: key, value: value });
    } },
    removeItem: { value: function (key) {
      if (arguments.length < 1) throw new TypeError('removeItem requires a key');
      rpc({ operation: 'remove', key: String(key) });
    } },
    clear: { value: function () {
      // Never clear Keychain/native config, nor arbitrary future native keys.
      keys().forEach(function (key) { rpc({ operation: 'remove', key: key }); });
    } },
    key: { value: function (index) {
      const number = Number(index);
      if (!Number.isFinite(number) || number < 0) return null;
      return keys()[Math.floor(number)] || null;
    } },
    length: { get: function () { return keys().length; } },
    [Symbol.toStringTag]: { value: 'Storage' }
  });
  Object.freeze(storage);
  // Do NOT access the original WK localStorage getter, which can throw for custom schemes.
  // If installation fails, readiness remains false; the packaged entry must refuse to mount.
  Object.defineProperty(window, 'localStorage', { value: storage, writable: false, configurable: false });
  storageInstalled = true;

  const validID = /^[A-Za-z0-9_.:-]{1,64}$/;
  const actions = Object.freeze(['settings:get', 'settings:save', 'models', 'chat']);
  function post(value) {
    const handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ziweinative;
    if (!handler || typeof handler.postMessage !== 'function') throw new DOMException('原生服务暂时不可用。', 'InvalidStateError');
    handler.postMessage(value);
  }
  function id(value) {
    if (typeof value !== 'string' || !validID.test(value)) throw new TypeError('Invalid native request id');
    return value;
  }
  const bridge = Object.freeze({
    request: function (requestID, action, payload) {
      id(requestID);
      if (!actions.includes(action) || typeof payload !== 'string') throw new TypeError('Invalid native request');
      if (encoder.encode(payload).byteLength > (action === 'chat' ? 128 * 1024 : 8 * 1024)) throw new DOMException('请求内容过大。', 'QuotaExceededError');
      post({ kind: 'request', id: requestID, action: action, payload: payload });
    },
    cancel: function (requestID) { post({ kind: 'cancel', id: id(requestID) }); },
    appearance: function (value) {
      if (!['system', 'light', 'dark'].includes(value)) throw new TypeError('Invalid appearance');
      post({ kind: 'appearance', value: value });
    },
    haptic: function (value) {
      if (!['selection', 'impact', 'success'].includes(value)) throw new TypeError('Invalid feedback');
      post({ kind: 'haptic', value: value });
    }
  });
  Object.defineProperty(window, 'ZiweiNative', { value: bridge, writable: false, configurable: false });
  // Native responses invoke the adapter's __ziweiNativeDispatch(base64-of-entire-UTF8-JSON).
  // Do not reinterpret chunk bodies here: Native already translates chat SSE to delta.text.
}());
