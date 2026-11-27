// Real HTTPS website smoke; all provider traffic is a synthetic, intercepted fixture.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=fileURLToPath(new URL('../',import.meta.url));
const url=process.argv[2]||'https://2863281450.github.io/ziwei-ios-offline/';
assert.equal(new URL(url).protocol,'https:');
const output=path.join(root,'verification/pwa');await fs.mkdir(output,{recursive:true});
const report={url,checks:[],errors:[],realPaidAIRequests:0};
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']});
try{
 const context=await browser.newContext({viewport:{width:430,height:932},deviceScaleFactor:2,isMobile:true,hasTouch:true,reducedMotion:'reduce',colorScheme:'light'});
 const page=await context.newPage();page.on('pageerror',error=>report.errors.push(error.message));
 const chatBodies=[];const provider='https://pwa-provider.invalid';
 await context.route(provider+'/**',async route=>{
  const request=route.request();const headers={'access-control-allow-origin':new URL(url).origin,'access-control-allow-methods':'GET,POST,OPTIONS','access-control-allow-headers':'authorization,content-type','cache-control':'no-store'};
  if(request.method()==='OPTIONS'){await route.fulfill({status:204,headers});return;}
  if(request.url().endsWith('/models')){await route.fulfill({status:200,headers:{...headers,'content-type':'application/json'},body:JSON.stringify({data:[{id:'pwa-preview-model'}]})});return;}
  assert(request.url().endsWith('/chat/completions'));chatBodies.push(JSON.parse(request.postData()));
  await route.fulfill({status:200,headers:{...headers,'content-type':'text/event-stream'},body:'data: '+JSON.stringify({choices:[{delta:{content:'这是网页界面演示，不是真实模型预测。'},finish_reason:null}]})+'\n\ndata: '+JSON.stringify({choices:[{delta:{},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n'});
 });
 await page.addInitScript(()=>{
  if(localStorage.getItem('ziwei-pwa-smoke-seeded'))return;
  const raw={name:'网页界面示例',year:'1998',month:'06',day:'15',clockHour:'08',clockMinute:'00',unknownTime:false,province:'',city:'',longitude:120,gender:'female'};
  const item={id:'pwa-sample-v1',title:'网页界面示例',birthInfo:{year:1998,month:6,day:15,hour:4,gender:'female',name:raw.name,leapMonthPolicy:'split'},formData:raw,createdAt:'2026-01-01T00:00:00.000Z',updatedAt:'2026-01-01T00:00:00.000Z'};
  localStorage.setItem('ziwei-saved-charts-v1',JSON.stringify({version:1,activeId:item.id,records:[item]}));
  localStorage.setItem('ziwei-ui-preferences-v1',JSON.stringify({appearance:'light',reduceMotion:true,reduceTransparency:false,haptics:false}));
  localStorage.setItem('ziwei-pwa-config-v1',JSON.stringify({version:1,baseUrl:'https://pwa-provider.invalid/v1',model:'pwa-preview-model',maxTokens:4096}));
  localStorage.setItem('ziwei-pwa-smoke-seeded','1');
 });
 const response=await page.goto(url,{waitUntil:'networkidle'});assert.equal(response.status(),200);
 await page.locator('.ios-chart-grid').waitFor();assert.equal(await page.locator('.ios-palace').count(),12);
 const manifestURL=await page.locator('link[rel="manifest"]').getAttribute('href');assert(manifestURL);
 const manifestResponse=await context.request.get(new URL(manifestURL,url).href);assert.equal(manifestResponse.status(),200);
 const manifest=await manifestResponse.json();assert.equal(manifest.display,'standalone');assert(new URL(manifest.start_url,new URL(manifestURL,url)).pathname.startsWith(new URL(url).pathname));
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1),false);
 await page.screenshot({path:path.join(output,'home-light.png')});
 report.checks.push('HTTPS subpath, iPhone-size layout, restored twelve-palace chart, install manifest');
 await page.getByRole('button',{name:'设置',exact:true}).click();
 await page.getByLabel('服务 API 地址').fill(provider+'/v1');await page.getByLabel('API Key',{exact:true}).fill('synthetic-pwa-key-only');
 await page.locator('.ios-settings-save').click();
 await page.getByText('本次已应用',{exact:true}).waitFor({state:'visible',timeout:10000});
 assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes('synthetic-pwa-key-only')),false);
 await page.getByRole('button',{name:'AI 解读',exact:true}).click();
 const question=page.getByRole('textbox',{name:/问题/});await question.fill('仅作网页界面测试');
 const consent=page.getByRole('switch',{name:/同意发送/});if(await consent.getAttribute('aria-checked')!=='true')await consent.click();
 await page.getByRole('button',{name:'发送解读问题',exact:true}).click();
 await page.getByText('这是网页界面演示，不是真实模型预测。',{exact:false}).waitFor();
 assert.equal(chatBodies.length,1);assert.equal(chatBodies[0].max_tokens??chatBodies[0].max_completion_tokens,4096);
 assert.equal(chatBodies[0].messages.at(-1).content,'仅作网页界面测试');assert(!JSON.stringify(chatBodies[0]).includes('网页界面示例'));
 await page.screenshot({path:path.join(output,'insight-light.png')});
 report.checks.push('fake-provider browser stream, explicit consent, original question, private name stripped, cap4096, Key absent from storage');
 await page.getByRole('button',{name:'命盘',exact:true}).click();
 await page.evaluate(async()=>{await navigator.serviceWorker.ready;});
 await page.reload({waitUntil:'networkidle'});await page.locator('.ios-chart-grid').waitFor();
 assert.equal(await page.evaluate(()=>Boolean(navigator.serviceWorker.controller)),true);
 const cached=await page.evaluate(async()=>{const names=await caches.keys();return(await Promise.all(names.filter(name=>name.startsWith('ziwei-pwa')).map(async name=>(await(await caches.open(name)).keys()).map(request=>request.url)))).flat();});
 assert(cached.length>=5);assert(cached.every(item=>new URL(item).origin===new URL(url).origin&&!new URL(item).pathname.includes('/api/')));
 assert(!cached.some(item=>item.includes('pwa-provider.invalid')||item.includes('synthetic-pwa-key-only')));
 await context.setOffline(true);await page.reload({waitUntil:'domcontentloaded'});await page.locator('.ios-chart-grid').waitFor();assert.equal(await page.locator('.ios-palace').count(),12);
 assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('ziwei-saved-charts-v1')).records[0].formData.clockHour),'08');
 await page.evaluate(()=>window.scrollTo(0,Math.max(0,document.querySelector('.ios-chart-grid').getBoundingClientRect().top+window.scrollY-76)));
 await page.screenshot({path:path.join(output,'chart-offline.png')});report.checks.push('real service-worker static-only cache, offline reload, saved raw clock retained');
 await context.setOffline(false);await page.setViewportSize({width:320,height:740});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1),false);
 report.checks.push('320px no horizontal overflow');
 assert.deepEqual(report.errors,[]);await context.close();report.passed=true;
}finally{await browser.close();await fs.writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2)+'\n');}
console.log('Live HTTPS PWA smoke passed:',report.checks.length,'checks; no real paid inference.');
