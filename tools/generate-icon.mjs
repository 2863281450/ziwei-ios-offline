// Optional one-time artwork generator; CI uses the committed PNG and does not need Playwright.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
const root=fileURLToPath(new URL('../',import.meta.url));
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const svg='<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 108 108"><rect width="108" height="108" fill="#287fef"/><path fill="#625ddd" d="M0 76Q53 28 108 48V108H0Z"/><circle cx="54" cy="54" r="36" fill="none" stroke="#ffffff" stroke-opacity=".27" stroke-width="1.5"/><path fill="white" d="M54 25 62 46 83 54 62 62 54 83 46 62 25 54 46 46Z M80 19 83 26 90 29 83 32 80 39 77 32 70 29 77 26Z"/></svg>';
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu']});
let rgb;
try{
 const page=await browser.newPage();await page.setContent('<!doctype html><canvas width="1024" height="1024"></canvas>');
 const encoded=await page.evaluate(async source=>{const canvas=document.querySelector('canvas');const ctx=canvas.getContext('2d',{alpha:false});ctx.fillStyle='#287fef';ctx.fillRect(0,0,1024,1024);const image=new Image();image.src='data:image/svg+xml;base64,'+btoa(source);await image.decode();ctx.drawImage(image,0,0,1024,1024);const rgba=ctx.getImageData(0,0,1024,1024).data;const rgb=new Uint8Array(1024*1024*3);for(let i=0,j=0;i<rgba.length;i+=4){rgb[j++]=rgba[i];rgb[j++]=rgba[i+1];rgb[j++]=rgba[i+2];}let result='';for(let i=0;i<rgb.length;i+=32768)result+=String.fromCharCode(...rgb.subarray(i,i+32768));return btoa(result);},svg);
 rgb=Buffer.from(encoded,'base64');
}finally{await browser.close();}
const crcTable=Array.from({length:256},(_,value)=>{for(let i=0;i<8;i++)value=value&1?0xedb88320^(value>>>1):value>>>1;return value>>>0;});
function chunk(type,data){const name=Buffer.from(type);const body=Buffer.concat([name,data]);let crc=0xffffffff;for(const byte of body)crc=crcTable[(crc^byte)&255]^(crc>>>8);const header=Buffer.alloc(4);header.writeUInt32BE(data.length);const tail=Buffer.alloc(4);tail.writeUInt32BE((crc^0xffffffff)>>>0);return Buffer.concat([header,body,tail]);}
const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(1024,0);ihdr.writeUInt32BE(1024,4);ihdr[8]=8;ihdr[9]=2;
const raw=Buffer.alloc(1024*(1024*3+1));for(let y=0;y<1024;y++)rgb.copy(raw,y*(3072+1)+1,y*3072,(y+1)*3072);
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
const output=path.join(root,'ios/Assets.xcassets/AppIcon.appiconset');await fs.mkdir(output,{recursive:true});await fs.writeFile(path.join(output,'AppIcon.png'),png,{flag:'wx'});console.log('Original opaque RGB app icon generated:',png.length,'bytes');
