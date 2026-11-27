import test from 'node:test';
import assert from 'node:assert/strict';
import {initializeAppearance} from '../web/ios/preferences';

test('iOS system appearance remains unspecified natively so OS changes can reach WebKit media queries',()=>{
 const saved=['window','document','localStorage'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)] as const);
 const calls:string[]=[];let dark=false;let preference='system';
 const element={dataset:{} as Record<string,string>,style:{colorScheme:''}};
 Object.defineProperty(globalThis,'window',{configurable:true,value:{matchMedia:()=>({matches:dark}),ZiweiNative:{appearance:(mode:string)=>calls.push(mode)}}});
 Object.defineProperty(globalThis,'document',{configurable:true,value:{documentElement:element}});
 Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:()=>JSON.stringify({appearance:preference})}});
 try{
  initializeAppearance();assert.equal(element.dataset.theme,'light');assert.equal(calls.at(-1),'system');
  dark=true;initializeAppearance();assert.equal(element.dataset.theme,'dark');assert.equal(calls.at(-1),'system');
  preference='light';initializeAppearance();assert.equal(element.dataset.theme,'light');assert.equal(calls.at(-1),'light');
  preference='dark';dark=false;initializeAppearance();assert.equal(element.dataset.theme,'dark');assert.equal(calls.at(-1),'dark');
 }finally{for(const [key,descriptor] of saved){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key);}}
});
