#!/usr/bin/env python3
"""One-time local snapshot: copy only audited client dependency graph, never a project directory."""
from pathlib import Path
import hashlib,json
ROOT=Path(__file__).resolve().parents[1]
UP=ROOT.parent/'ziwei-doushu'
ANDROID=ROOT.parent/'ziwei-android'
meta=json.loads((ANDROID/'build/web-metafile.json').read_text())
allowed_lib={'ai-original-prompts.ts','ai-time-client.ts','ai-stream.ts','ai-limits.ts','ai-models-client.ts','saved-charts.ts','ai-server/payload.ts','ai-server/security.ts'}
manifest=[]
def add(source,target,transform=None):
    assert source.is_file() and not source.is_symlink(),source
    text=source.read_text(encoding='utf-8')
    if transform:text=transform(text)
    dest=ROOT/target;dest.parent.mkdir(parents=True,exist_ok=True)
    if dest.exists():
        if dest.read_text(encoding='utf-8')!=text:raise RuntimeError('Refusing to overwrite changed snapshot: '+str(dest))
    else:
        with dest.open('x',encoding='utf-8') as output:output.write(text)
    manifest.append({'path':target,'sha256':hashlib.sha256(text.encode()).hexdigest()})
inputs=set()
for name in meta['inputs']:
    full=(ANDROID/name).resolve()
    if not full.is_relative_to(UP.resolve()) or 'node_modules' in full.parts:continue
    rel=full.relative_to(UP.resolve()).as_posix()
    assert rel.startswith('lib/'),rel
    tail=rel[4:]
    assert (tail.startswith('ziwei/') and full.suffix in {'.ts','.json'}) or tail in allowed_lib,rel
    inputs.add(rel)
inputs.update({'lib/ziwei/types.ts','lib/ziwei/lunar-javascript.d.ts'})
for rel in sorted(inputs):add(UP/rel,'source/'+rel)
ui_names=['App.tsx','IosBirthForm.tsx','IosSettings.tsx','IosInsight.tsx','IosChart.tsx','IosLibrary.tsx','ui.tsx','preferences.tsx','contracts.ts','ios.css','forms.css','insight.css']
for name in ui_names:
    def platform(text):
        return text.replace('Android Keystore','iOS Keychain').replace('紫微排盘 1.1.0','紫微排盘 1.0.0 iOS').replace('独立离线版 · 无需启动 Ubuntu','iPhone 离线独立版').replace('nativeUi()?.appearance?.(theme)','nativeUi()?.appearance?.(preferences.appearance)')
    add(ANDROID/'web/ios'/name,'web/ios/'+name,platform)
add(ANDROID/'web/native-api.ts','web/native-api.ts',lambda text:text.replace("'../../ziwei-doushu/lib/ai-server/payload'","'@/lib/ai-server/payload'").replace("'../../ziwei-doushu/lib/ai-server/security'","'@/lib/ai-server/security'"))
add(UP/'LICENSE','LICENSE')
# This file contains only an exported type; do not pull the legacy browser form into the iOS snapshot.
stub='export interface BirthFormState { name:string;year:string;month:string;day:string;clockHour:string;clockMinute:string;unknownTime:boolean;province:string;city:string;longitude:number;gender:"male"|"female"; }\n'
dest=ROOT/'source/components/BirthForm.ts';dest.parent.mkdir(parents=True,exist_ok=True)
if not dest.exists():dest.write_text(stub)
else:assert dest.read_text()==stub
manifest.append({'path':'source/components/BirthForm.ts','sha256':hashlib.sha256(stub.encode()).hexdigest()})
for package,relative in [('React','react/LICENSE'),('ReactDOM','react-dom/LICENSE'),('Framer Motion','framer-motion/LICENSE.md'),('lunar-javascript','lunar-javascript/LICENSE'),('iztro','iztro/LICENSE')]:
    add(UP/'node_modules'/relative,'source/licenses/'+package.replace(' ','-')+'.txt')
(ROOT/'source/provenance.json').write_text(json.dumps({'upstream':'https://github.com/Renhuai123/ziwei-doushu','sourceFiles':manifest,'excludes':['.local','API keys','saved charts','Android signing identity','DSH config']},ensure_ascii=False,indent=2)+'\n')
versions={}
for name in ['react','react-dom','framer-motion','iztro','lunar-javascript','postcss','autoprefixer','tsx','typescript','@types/node','@types/react','@types/react-dom']:
    versions[name]=json.loads((UP/'node_modules'/name/'package.json').read_text())['version']
versions['esbuild']=json.loads((UP/'node_modules/tsx/node_modules/esbuild/package.json').read_text())['version']
(ROOT/'tools/dependency-versions.json').write_text(json.dumps(versions,indent=2)+'\n')
print('Copied public client sources:',len(manifest),'files; no personal settings, credentials or signing files read.')
