import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from '../web/ios/App';
import { BottomSheet, Button, Icon } from '../web/ios/ui';
import { initializeAppearance, IosPreferencesProvider } from '../web/ios/preferences';
import { APP_ORIGIN, createNativeClient } from '../web/native-api';
import { createBrowserBridge } from './backend';

// The provider transport is captured before installing the virtual /api namespace.
// No browser bridge or credential getter is published on window.ZiweiNative.
const originalFetch = window.fetch.bind(window);
let transportEpoch = 0;
let publicStorageAvailable = true;
function installBrowserApi() {
  const epoch = ++transportEpoch;
  let alive = true;
  let storage: Storage | undefined;
  try { storage = window.localStorage; publicStorageAvailable = true; }
  catch { publicStorageAvailable = false; }
  let client: ReturnType<typeof createNativeClient> | undefined;
  const bridge = createBrowserBridge({ fetch: originalFetch, storage, emit(event) {
    if (!alive || epoch !== transportEpoch || !client) return;
    const bytes = new TextEncoder().encode(JSON.stringify(event));
    // Entire UTF-8 event is base64, not its SSE body. Avoid spreading large arrays on the stack.
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    client.dispatch(btoa(binary));
  } });
  client = createNativeClient({ bridge, baseUrl: `${APP_ORIGIN}/chart` });
  window.fetch = client.fetch;
  return { dispose() {
    if (!alive) return;
    alive = false;
    client?.dispose(); bridge.dispose();
  } };
}

let transport = installBrowserApi();
window.addEventListener('pagehide', () => {
  window.dispatchEvent(new Event('ziwei-browser-suspend'));
  transport.dispose(); // Cancels requests AND erases the backend's memory-only key.
});
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  transport = installBrowserApi();
  // PWA-build-only listeners refresh AI settings, but never remount the chart/draft tree.
  window.dispatchEvent(new Event('ziwei-browser-resume'));
});

function installedMode() {
  return window.matchMedia('(display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}
function PwaHelp() {
  const [open, setOpen] = useState(false);
  const [standalone, setStandalone] = useState(installedMode);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [updateReady, setUpdateReady] = useState(false);
  const [storageAvailable, setStorageAvailable] = useState(publicStorageAvailable);
  const [cacheState, setCacheState] = useState<'waiting' | 'ready' | 'unavailable'>('waiting');
  useEffect(() => {
    const media = window.matchMedia('(display-mode: standalone)');
    const mode = () => setStandalone(installedMode());
    const connection = () => setOffline(!navigator.onLine);
    const resumed = () => setStorageAvailable(publicStorageAvailable);
    window.addEventListener('ziwei-browser-resume', resumed);
    media.addEventListener('change', mode);
    window.addEventListener('online', connection); window.addEventListener('offline', connection);
    let disposed = false;
    let registration: ServiceWorkerRegistration | undefined;
    let installing: ServiceWorker | null = null;
    const workerState = () => {
      if (disposed || !installing) return;
      if (installing.state === 'installed') {
        if (navigator.serviceWorker.controller) setUpdateReady(true);
        else setCacheState('ready');
      }
      if (installing.state === 'redundant') setCacheState('unavailable');
    };
    const updateFound = () => {
      installing?.removeEventListener('statechange', workerState);
      installing = registration?.installing || null;
      installing?.addEventListener('statechange', workerState);
    };
    if ('serviceWorker' in navigator && window.isSecureContext) {
      const entry = document.querySelector<HTMLScriptElement>('script[data-ziwei-entry]');
      const base = new URL('./', entry?.src || window.location.href);
      navigator.serviceWorker.register(new URL('service-worker.js', base), { scope: base.pathname, updateViaCache: 'none' }).then(value => {
        if (disposed) return;
        registration = value;
        if (value.waiting && navigator.serviceWorker.controller) setUpdateReady(true);
        if (value.active) setCacheState('ready');
        value.addEventListener('updatefound', updateFound); updateFound();
      }).catch(() => { if (!disposed) setCacheState('unavailable'); });
    } else setCacheState('unavailable');
    return () => {
      disposed = true; media.removeEventListener('change', mode);
      window.removeEventListener('ziwei-browser-resume', resumed);
      window.removeEventListener('online', connection); window.removeEventListener('offline', connection);
      registration?.removeEventListener('updatefound', updateFound);
      installing?.removeEventListener('statechange', workerState);
    };
  }, []);
  return <>
    <button type="button" className="pwa-help-toggle" aria-label="网页安装、离线与隐私说明" onClick={() => setOpen(true)}>
      <Icon name={offline ? 'shield' : 'info'} size={15} />{offline ? '离线网页' : '网页说明'}{updateReady && <span className="pwa-update-dot" />}
    </button>
    <BottomSheet open={open} onClose={() => setOpen(false)} title={standalone ? '主屏幕网页版' : 'Safari 网页版'} description="排盘与已保存命盘可离线；AI 需要网络与服务商 CORS 支持。" className="pwa-info-sheet" footer={<Button type="button" onClick={() => setOpen(false)}>知道了</Button>}>
      {!standalone && <section className="pwa-info-section"><h3>添加到 iPhone 主屏幕</h3><ol><li>用 Safari 打开此网页。</li><li>轻点分享，再选择「添加到主屏幕」。</li><li>添加后从图标打开，无需签名。</li></ol></section>}
      <section className="pwa-info-section"><h3>Key 不会保存到磁盘</h3><p>API Key 仅在当前网页会话的内存中使用，不是 Keychain 加密存储。刷新、离开网页或会话结束后需重新填写。服务地址、模型与生成上限可由浏览器保留。</p><p>AI 请求由浏览器直接发给你设置的 HTTPS 服务。服务商必须允许此网页的 CORS 请求；不兼容时检测或解读会失败，不会自动代理或重试。</p></section>
      {!storageAvailable && <div className="pwa-update-note" role="alert">浏览器存储不可用：公共 AI 参数也只能在当前会话使用，命盘无法持久保存。不要把临时画面当作存盘。</div>}
      <section className="pwa-info-section"><h3>离线与本机存盘</h3><p>{cacheState === 'ready' ? '离线页面资源已就绪。' : cacheState === 'waiting' ? '正在准备离线页面，请先保持联网。' : '离线资源未能就绪，请保持联网后重新打开。'}静态缓存不包含 API Key、命盘资料或 AI 响应，也不代表 AI 能离线使用。</p><p>请在命盘生成后点击「保存」。存盘留在此浏览器／主屏幕网页内；清除 Safari 网站数据或系统回收可能导致丢失，重要资料请另行留底。</p></section>
      {updateReady && <div className="pwa-update-note" role="status">新版本已准备。先保存命盘、完成当前操作，再关闭此网站的所有页面后重新打开。不会自动刷新或丢弃你的草稿。</div>}
      <a className="pwa-licenses" href="./notices.txt" target="_blank" rel="noopener noreferrer">开源许可与致谢</a>
    </BottomSheet>
  </>;
}

const measureViewport = () => {
  const viewport = window.visualViewport;
  document.documentElement.style.setProperty('--pwa-viewport-height', `${viewport?.height || window.innerHeight}px`);
  const editable = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  document.documentElement.dataset.pwaKeyboard = String(editable && !!viewport && viewport.height < window.innerHeight - 120);
};
document.documentElement.classList.add('pwa-document');
window.visualViewport?.addEventListener('resize', measureViewport);
window.addEventListener('resize', measureViewport);
document.addEventListener('focusin', measureViewport); document.addEventListener('focusout', measureViewport);
measureViewport();
initializeAppearance();
const syncThemeColor = () => {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = document.documentElement.dataset.theme === 'dark' ? '#000000' : '#f2f2f7';
};
new MutationObserver(syncThemeColor).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
syncThemeColor();
const root = document.getElementById('root');
if (!root) throw new Error('网页缺少挂载节点。');
createRoot(root).render(<IosPreferencesProvider><div className="pwa-shell"><App /><PwaHelp /></div></IosPreferencesProvider>);
