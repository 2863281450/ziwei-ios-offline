#!/usr/bin/env python3
"""Verify a successful cloud artifact and copy immutable deliverables, without signing or credentials."""
from pathlib import Path
import hashlib,json,plistlib,re,shutil,struct,subprocess,sys,zipfile
ROOT=Path(__file__).resolve().parents[1]
run=sys.argv[1];assert re.fullmatch(r'[0-9]+',run)
base=ROOT/'verification'/('cloud-'+run)
workflow=json.loads((base/'run.json').read_text())
assert workflow['conclusion']=='success'
subprocess.run(['git','diff','--quiet','--','ios','web','source','.github'],cwd=ROOT,check=True)
report=json.loads((base/'dist/build-report.json').read_text())
smoke=json.loads((base/'verification/simulator-report.json').read_text())
assert report['platform']=='iPhoneOS' and report['architecture']=='arm64'
assert not report['signedForInstallation'] and not report['installableAsDownloaded']
assert smoke['passed'] and smoke['syntheticDataOnly'] and smoke['realAIRequests']==0
assert {item['phase'] for item in smoke['phases'] if item['ok']}=={'home','chart'}
ipa=base/'dist'/report['artifact'];digest=hashlib.sha256(ipa.read_bytes()).hexdigest()
assert digest==report['sha256']
version=json.loads((ROOT/'package.json').read_text())['version']
with zipfile.ZipFile(ipa) as archive:
    names=archive.namelist();assert len(names)==len(set(names))
    assert not any(name.startswith('/') or '..' in Path(name).parts for name in names)
    prefix='Payload/Ziwei.app/'
    info=plistlib.loads(archive.read(prefix+'Info.plist'))
    assert info['CFBundleIdentifier']=='org.local.ziweidoushu'
    assert info['CFBundleShortVersionString']==version and 'UILaunchScreen' in info
    assert 'iPhoneOS' in info['CFBundleSupportedPlatforms']
    executable=archive.read(prefix+info['CFBundleExecutable'])
    assert struct.unpack('<II',executable[:8])==(0xfeedfacf,0x0100000c)
    assert b'CI_SAMPLE' not in executable and b'--ci-smoke-home' not in executable
    assert not any(name.endswith(('.mobileprovision','.p12','.p8','.jks')) or '.signing/' in name or '.local/' in name for name in names)
    js=archive.read(prefix+'Web/app.js')
    assert b'preview-model' not in js and b'PRIVATE_VISUAL_NAME' not in js
    assert "connect-src 'none'" in archive.read(prefix+'Web/index.html').decode()
    assert archive.read(prefix+'Web/notices.txt')
folder=Path('/sdcard/Download/DSH-Go');folder.mkdir(parents=True,exist_ok=True)
assert folder.resolve().is_relative_to(Path('/sdcard/Download').resolve())
def copy(source,name):
    sha=hashlib.sha256(source.read_bytes()).hexdigest();dest=folder/name
    if dest.exists() and hashlib.sha256(dest.read_bytes()).hexdigest()!=sha:dest=folder/(Path(name).stem+'-'+sha[:8]+Path(name).suffix)
    if not dest.exists():
        with source.open('rb') as src,dest.open('xb') as dst:shutil.copyfileobj(src,dst)
    assert hashlib.sha256(dest.read_bytes()).hexdigest()==sha
    return str(dest)
artifact=copy(ipa,'紫微排盘-iOS-'+version+'-未签名.ipa')
previews=[copy(base/'verification/simulator-home.png','紫微排盘-iOS-'+version+'-模拟器首页.png'),copy(base/'verification/simulator-chart.png','紫微排盘-iOS-'+version+'-模拟器命盘.png')]
result={'conclusion':'success','runId':int(run),'url':workflow['url'],'headSha':workflow['headSha'],'artifact':artifact,'previews':previews,'version':version,'sha256':digest,'bytes':ipa.stat().st_size,'realAIRequests':0,'simulator':smoke,'requiresSigningForInstallation':True,'deviceInstallationPerformed':False,'includesUserCredentials':False}
(ROOT/'verification/cloud-final.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
print(json.dumps(result,ensure_ascii=False,indent=2))
