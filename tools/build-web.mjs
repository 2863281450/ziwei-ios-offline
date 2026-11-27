import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import postcss from 'postcss';
import autoprefixer from 'autoprefixer';
const root=fileURLToPath(new URL('../',import.meta.url));
const out=path.join(root,'ios/Resources/Web');
await fs.mkdir(out,{recursive:true});
const result=await esbuild.build({entryPoints:[path.join(root,'web/main.tsx')],outfile:path.join(out,'app.js'),absWorkingDir:root,bundle:true,format:'iife',platform:'browser',target:['safari16'],jsx:'automatic',minify:true,metafile:true,sourcemap:false,legalComments:'eof',alias:{'@':path.join(root,'source')},define:{'process.env.NODE_ENV':'"production"'}});
for(const name of Object.keys(result.metafile.inputs)){
 if(name.includes('.local/')||name.includes('.signing/')||name.includes('ai-server/config.')||name.includes('ai-server/handlers.'))throw Error('Private/server input blocked');
}
const css=(await Promise.all(['ios.css','forms.css','insight.css'].map(name=>fs.readFile(path.join(root,'web/ios',name),'utf8')))).join('\n');
const prefixed=await postcss([autoprefixer]).process(css,{from:undefined});
const compressed=await esbuild.transform(prefixed.css,{loader:'css',minify:true,target:'safari16'});
await fs.writeFile(path.join(out,'app.css'),compressed.code);
const csp="default-src 'none'; script-src ziwei-local://app; style-src ziwei-local://app 'unsafe-inline'; img-src ziwei-local://app data: blob:; font-src ziwei-local://app; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
await fs.writeFile(path.join(out,'index.html'),`<!doctype html>\n<html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="color-scheme" content="light dark"><title>紫微排盘</title><link rel="stylesheet" href="ziwei-local://app/app.css"></head><body><div id="root"></div><script defer src="ziwei-local://app/app.js"></script></body></html>\n`);
let notice='紫微排盘 iOS 离线独立版\nBased on https://github.com/Renhuai123/ziwei-doushu\nNo personal API credentials, chart records or signing certificates are included.\n\n';
notice+='===== Ziwei =====\n'+await fs.readFile(path.join(root,'LICENSE'),'utf8');
for(const name of ['React','ReactDOM','Framer-Motion','lunar-javascript','iztro'])notice+=`\n===== ${name} =====\n`+await fs.readFile(path.join(root,'source/licenses',name+'.txt'),'utf8');
await fs.writeFile(path.join(out,'notices.txt'),notice);
const version=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8')).version;
await fs.writeFile(path.join(out,'build-info.json'),JSON.stringify({version,platform:'iOS',offlineCharts:true,requiresExternalServer:false,includesUserApiKey:false,builtAt:new Date().toISOString()},null,2));
await fs.mkdir(path.join(root,'build'),{recursive:true});
await fs.writeFile(path.join(root,'build/web-metafile.json'),JSON.stringify(result.metafile,null,2));
console.log('iOS offline assets built:',Object.keys(result.metafile.inputs).length,'public modules');
