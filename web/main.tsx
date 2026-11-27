import { createRoot } from 'react-dom/client';
import { APP_ORIGIN, createNativeClient, type NativeBridge } from './native-api';
import App from './ios/App';
import { initializeAppearance, IosPreferencesProvider } from './ios/preferences';

// The fixed HTTPS base is an internal request namespace, not a server we connect to.
// WKURLSchemeHandler's custom scheme may have opaque location.origin; do not resolve API URLs against it.
const nativeWindow = window as unknown as {
  ZiweiNative?: NativeBridge; __ziweiNativeDispatch?: (value:string)=>void;
  __ziweiLocalStorageReady?: boolean;
};
function install() {
  const client=createNativeClient({bridge:nativeWindow.ZiweiNative,baseUrl:APP_ORIGIN+'/chart'});
  window.fetch=client.fetch;nativeWindow.__ziweiNativeDispatch=client.dispatch;
  return client;
}
const root=document.getElementById('root');
if(!root)throw new Error('本机页面缺少挂载节点。');
if(nativeWindow.__ziweiLocalStorageReady!==true){
  const message=document.createElement('p');
  message.style.cssText='padding:40px 24px;font:17px/1.7 system-ui;color:#1c1c1e;background:#f2f2f7';
  message.textContent='本机存储未能安全连接，已有资料未改动。请重新打开应用；不要通过清除数据来排查。';
  root.replaceChildren(message);
}else{
  let client=install();
  window.addEventListener('pagehide',()=>client.dispose());
  window.addEventListener('pageshow',event=>{if(event.persisted)client=install();});
  initializeAppearance();
  createRoot(root).render(<IosPreferencesProvider><App/></IosPreferencesProvider>);
}
