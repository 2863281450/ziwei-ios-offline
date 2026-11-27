// One-time generation of required PWA icon sizes; committed output means CI needs no browser.
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=fileURLToPath(new URL('../',import.meta.url));
const image=await fs.readFile(path.join(root,'ios/Assets.xcassets/AppIcon.appiconset/AppIcon.png'));
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']});
try{
 const page=await browser.newPage();await page.setContent('<!doctype html>');
 const folder=path.join(root,'pwa/icons');await fs.mkdir(folder,{recursive:true});
 for(const [size,name] of [[192,'icon-192.png'],[512,'icon-512.png'],[180,'apple-touch-icon.png']]){
  const encoded=await page.evaluate(async({size,source})=>{const icon=new Image();icon.src='data:image/png;base64,'+source;await icon.decode();const canvas=document.createElement('canvas');canvas.width=canvas.height=size;const ctx=canvas.getContext('2d',{alpha:false});ctx.drawImage(icon,0,0,size,size);return canvas.toDataURL('image/png').split(',')[1];},{size,source:image.toString('base64')});
  await fs.writeFile(path.join(folder,name),Buffer.from(encoded,'base64'),{flag:'wx'});
 }
}finally{await browser.close();}
console.log('PWA icons generated: 192px, 512px and 180px, original artwork only.');
