import path from 'node:path';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, 'build/pwa-site');
export const STATIC_FILES = Object.freeze(['index.html', 'app.js', 'app.css', 'manifest.webmanifest', 'icon-1024.png', 'apple-touch-icon.png', 'notices.txt', 'build-info.json']);

/** PWA-only, checked substitutions. Native sources are read, never rewritten. */
export function transformPwaSource(file, source, { version = '1.0.0' } = {}) {
  const name = path.basename(file);
  let result = source;
  const replace = (before, after) => {
    if (!result.includes(before)) throw new Error(`PWA source contract changed: ${name}`);
    result = result.replaceAll(before, after);
  };
  if (name === 'IosSettings.tsx') {
    replace("    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase());\n", '');
    replace("(url.protocol === 'https:' || (url.protocol === 'http:' && loopback))", "url.protocol === 'https:'");
    replace('请填写有效的 HTTPS 或本机 HTTP API 地址，不要包含密钥、查询参数或片段。', '请填写有效的 HTTPS API 地址，且服务商必须支持本网站 CORS；不要包含密钥、查询参数或片段。');
    replace('HTTPS 或本机 HTTP · 兼容 OpenAI', 'HTTPS + CORS · 兼容 OpenAI');
    replace('仅在此设备加密保存。更改地址会清空尚未保存的 Key。', 'Key 仅在本次网页会话内存，刷新或离开网页后重填；更改地址会清空未应用的 Key。');
    replace('可留空沿用已保存的密钥', '本次会话可留空沿用 Key');
    replace('已安全保存，无需重新填写', '仅本次会话可留空沿用');
    replace("state.configured ? '已保存'", "state.configured ? '本次已应用'");
    replace('已保存在此设备。可以回到命盘开始解读。', '已应用到当前网页会话。Key 不写入磁盘，刷新或离开网页后需重填。');
    replace('保存 AI 设置', '应用 AI 设置');
    replace('正在保存', '正在应用');
    replace('密钥由 iOS Keychain 加密保存在应用内，不会回显，也不会写入网页存储。应用直接连接你设置的服务，无需启动 Ubuntu。', 'API Key 仅保存在当前网页会话内存，不是 Keychain 存储。刷新、离开网页或会话结束后需重填。浏览器直接连接你的 HTTPS 服务，服务商必须允许本网站 CORS 请求。');
    replace('模型列表不保证聊天可用；首次解读才会验证接口。清除应用数据或卸载将丢失命盘与设置。', '模型列表不保证聊天可用；首次解读才会验证接口。公共地址、模型和生成上限可由浏览器保留；清除网站数据或系统回收可能丢失本机记录。');
    // Returning to a tab must never trust the previous document-session key/configured flag.
    replace('} else if (!state.loaded) void load(); else scheduleDiscovery();', '} else void load();');
    replace("model: data?.configured && typeof data?.model === 'string' ? data.model : '',", "model: typeof data?.model === 'string' ? data.model : '',");
    const activeEffect = '  useEffect(() => { controller.setActive(active); return () => controller.setActive(false); }, [controller, active]);';
    replace(activeEffect, `${activeEffect}\n  useEffect(() => {\n    const suspend = () => { controller.setActive(false); controller.changeKey(''); };\n    const resume = () => { controller.setActive(active); };\n    window.addEventListener('ziwei-browser-suspend', suspend);\n    window.addEventListener('ziwei-browser-resume', resume);\n    return () => { window.removeEventListener('ziwei-browser-suspend', suspend); window.removeEventListener('ziwei-browser-resume', resume); };\n  }, [controller, active]);`);
  } else if (name === 'App.tsx') {
    replace("window.location.pathname === '/ai-settings'", "window.location.pathname.endsWith('/ai-settings')");
    replace('模型配置已安全保存。', 'AI 设置已应用到当前网页会话。');
    replace('紫微排盘 1.0.0 iOS<br/>iPhone 离线独立版', `紫微排盘 ${version} 网页版<br/>Safari / 主屏幕 · 离线排盘`);
    replace('只保存在本应用，不上传云端。以后打开会自动恢复。', '命盘保存在此浏览器的网站数据中，不上传云端。清除数据或系统回收可能丢失。');
    replace('卸载应用或清除本应用数据会丢失存盘。AI 对话不随命盘保存。', '清除 Safari 网站数据或系统回收可能丢失存盘。AI 对话与 Key 不随命盘保存。');
    const revision = '  const [settingsRevision, setSettingsRevision] = useState(0);';
    replace(revision, `${revision}\n  useEffect(() => {\n    const resume = () => { setSettingsRevision(value => value + 1); setToast('返回网页后 Key 已清除；AI 需在设置重新填写。命盘草稿仍保留。'); };\n    window.addEventListener('ziwei-browser-resume', resume);\n    return () => window.removeEventListener('ziwei-browser-resume', resume);\n  }, []);`);
  } else if (name === 'IosLibrary.tsx') {
    replace('存盘仅保存在本应用，离线可用。卸载或清除应用数据会丢失；不包含 AI 对话和 Key。', '命盘仅保存在此浏览器的网站数据中，离线可用。清除网站数据或系统回收可能丢失；不包含 AI 对话和 Key。');
  } else if (name === 'native-api.ts') {
    replace('原生服务返回的数据无效，请重试。', '网页 AI 响应格式无效，请重试。');
    replace('独立版没有此接口。', '网页版没有此接口。');
    replace('原生 AI 桥不可用，请在独立版应用内打开；离线排盘仍可使用。', '网页 AI 适配暂时不可用，请重新打开网页后填写 Key；离线排盘仍可使用。');
    replace('独立版禁止网页直接访问外部地址，请通过原生 AI 服务连接。', '请通过 AI 设置连接支持 HTTPS 与 CORS 的服务。');
    replace('原生 AI 请求超时，请稍后重试。', 'AI 请求超时，请稍后重试。');
    replace('无法连接原生 AI 服务，请重试。', '无法连接网页 AI 适配，请重新打开网页。');
  }
  return result;
}

export async function buildPwa() {
  const [{ default: postcss }, { default: autoprefixer }, esbuild] = await Promise.all([import('postcss'), import('autoprefixer'), import('esbuild')]);
  const version = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version;
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?$/.test(version)) throw new Error('Invalid public package version');
  await fs.mkdir(output, { recursive: true });
  const publicTransform = { name: 'pwa-only-platform-copy', setup(build) {
    build.onLoad({ filter: /(?:IosSettings|IosLibrary|App)\.tsx$|native-api\.ts$/ }, async args => {
      const permitted = new Set(['web/ios/IosSettings.tsx', 'web/ios/IosLibrary.tsx', 'web/ios/App.tsx', 'web/native-api.ts']);
      const relative = path.relative(root, args.path).split(path.sep).join('/');
      if (!permitted.has(relative)) return null;
      return { contents: transformPwaSource(args.path, await fs.readFile(args.path, 'utf8'), { version }), loader: args.path.endsWith('.tsx') ? 'tsx' : 'ts', resolveDir: path.dirname(args.path) };
    });
  } };
  const bundle = await esbuild.build({ entryPoints: [path.join(root, 'pwa/main.tsx')], outfile: path.join(output, 'app.js'), absWorkingDir: root,
    bundle: true, format: 'iife', platform: 'browser', target: ['safari16'], jsx: 'automatic', minify: true, metafile: true,
    sourcemap: false, legalComments: 'eof', alias: { '@': path.join(root, 'source') }, define: { 'process.env.NODE_ENV': '"production"' }, plugins: [publicTransform] });
  for (const name of Object.keys(bundle.metafile.inputs)) {
    if (name.includes('.local/') || name.includes('.signing/') || name.includes('ai-server/config.') || name.includes('ai-server/handlers.')
      || name.startsWith('ios/') || name.includes('web-bootstrap')) throw new Error('Private/native/server input blocked from PWA');
  }
  const css = (await Promise.all(['web/ios/ios.css', 'web/ios/forms.css', 'web/ios/insight.css', 'pwa/pwa.css'].map(file => fs.readFile(path.join(root, file), 'utf8')))).join('\n');
  const prefixed = await postcss([autoprefixer]).process(css, { from: undefined });
  const compressed = await esbuild.transform(prefixed.css, { loader: 'css', minify: true, target: 'safari16' });
  await fs.writeFile(path.join(output, 'app.css'), compressed.code);
  const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' https:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  await fs.writeFile(path.join(output, 'index.html'), `<!doctype html>\n<html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="color-scheme" content="light dark"><meta name="theme-color" content="#f2f2f7"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="default"><meta name="apple-mobile-web-app-title" content="紫微排盘"><meta name="description" content="Safari 与主屏幕离线紫微排盘；AI Key 仅会话内存，HTTPS 服务需支持 CORS。"><title>紫微排盘 · 网页版</title><link rel="manifest" href="./manifest.webmanifest"><link rel="apple-touch-icon" href="./apple-touch-icon.png"><link rel="icon" type="image/png" href="./icon-1024.png"><link rel="stylesheet" href="./app.css"></head><body><div id="root"></div><noscript>请允许本站 JavaScript 才能离线排盘；本页不内置 API Key。</noscript><script defer data-ziwei-entry src="./app.js"></script></body></html>\n`);
  const icon = await fs.readFile(path.join(root, 'ios/Assets.xcassets/AppIcon.appiconset/AppIcon.png'));
  await fs.writeFile(path.join(output, 'icon-1024.png'), icon);
  const optionalIcons = [];
  let manifestIcons = [{ src: './icon-1024.png', sizes: '1024x1024', type: 'image/png', purpose: 'any' }];
  const realIcons = await Promise.all(['icon-192.png', 'icon-512.png', 'apple-touch-icon.png'].map(async name => {
    try { return await fs.readFile(path.join(root, 'pwa/icons', name)); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }));
  if (realIcons.every(Boolean)) {
    for (const [index, size] of [192, 512, 180].entries()) {
      const data = realIcons[index];
      if (data.length < 24 || data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || data.readUInt32BE(16) !== size || data.readUInt32BE(20) !== size) throw new Error('PWA icon does not match its real declared dimensions');
    }
    await fs.writeFile(path.join(output, 'icon-192.png'), realIcons[0]);
    await fs.writeFile(path.join(output, 'icon-512.png'), realIcons[1]);
    await fs.writeFile(path.join(output, 'apple-touch-icon.png'), realIcons[2]);
    optionalIcons.push('icon-192.png', 'icon-512.png');
    manifestIcons = [192, 512].map(size => ({ src: `./icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any' }));
  } else await fs.writeFile(path.join(output, 'apple-touch-icon.png'), icon);
  await fs.writeFile(path.join(output, 'manifest.webmanifest'), JSON.stringify({ id: './', name: '紫微排盘', short_name: '紫微', description: '离线排盘与本机存盘，AI 需要支持 CORS 的 HTTPS 服务', lang: 'zh-CN', start_url: './', scope: './', display: 'standalone', orientation: 'any', background_color: '#f2f2f7', theme_color: '#f2f2f7', icons: manifestIcons }, null, 2));
  await fs.mkdir(path.join(output, 'licenses'), { recursive: true });
  let notices = '紫微排盘 Safari / PWA 网页版\nBased on https://github.com/Renhuai123/ziwei-doushu\nAPI Key is memory-only; no user credentials or chart records are packaged. AI requires HTTPS and provider CORS support.\n\n';
  for (const [name, file] of [['Ziwei', 'LICENSE'], ...['React', 'ReactDOM', 'Framer-Motion', 'lunar-javascript', 'iztro'].map(name => [name, `source/licenses/${name}.txt`])]) {
    const text = await fs.readFile(path.join(root, file), 'utf8');
    notices += `===== ${name} =====\n${text}\n\n`;
    await fs.writeFile(path.join(output, 'licenses', `${name}.txt`), text);
  }
  await fs.writeFile(path.join(output, 'notices.txt'), notices);
  await fs.writeFile(path.join(output, 'build-info.json'), JSON.stringify({ version, platform: 'Safari-PWA', offlineCharts: true, memoryOnlyApiKey: true, providerRequiresHTTPS: true, providerRequiresCORS: true, includesUserApiKey: false, builtAt: new Date().toISOString() }, null, 2));
  const worker = (await fs.readFile(path.join(root, 'pwa/service-worker.js'), 'utf8'))
    .replace('/*__ZIWEI_OPTIONAL_ICONS__*/[]', JSON.stringify(optionalIcons));
  const hash = crypto.createHash('sha256');
  hash.update(worker);
  for (const file of [...STATIC_FILES, ...optionalIcons]) { hash.update(file); hash.update(await fs.readFile(path.join(output, file))); }
  const buildID = hash.digest('hex').slice(0, 24);
  if (!worker.includes('__ZIWEI_BUILD_HASH__')) throw new Error('Service worker build-hash placeholder missing');
  await fs.writeFile(path.join(output, 'service-worker.js'), worker.replaceAll('__ZIWEI_BUILD_HASH__', buildID));
  await fs.writeFile(path.join(output, '.nojekyll'), '');
  const expected = new Set([...STATIC_FILES, 'icon-192.png', 'icon-512.png', 'service-worker.js', '.nojekyll', 'licenses']);
  for (const name of await fs.readdir(output)) if (!expected.has(name)) throw new Error('Unexpected file in public PWA output; inspect before publishing');
  const expectedLicenses = new Set(['Ziwei', 'React', 'ReactDOM', 'Framer-Motion', 'lunar-javascript', 'iztro'].map(name => `${name}.txt`));
  for (const name of await fs.readdir(path.join(output, 'licenses'))) if (!expectedLicenses.has(name)) throw new Error('Unexpected file in public license directory');
  await fs.mkdir(path.join(root, 'build'), { recursive: true });
  await fs.writeFile(path.join(root, 'build/pwa-metafile.json'), JSON.stringify(bundle.metafile, null, 2));
  console.log(`PWA public site built: ${Object.keys(bundle.metafile.inputs).length} modules, static build ${buildID}`);
  return { output, buildID, modules: Object.keys(bundle.metafile.inputs).length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await buildPwa();
