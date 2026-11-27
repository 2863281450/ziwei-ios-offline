#!/usr/bin/env python3
"""Package an unsigned iphoneos .app, never a simulator binary or signing identity."""
from pathlib import Path
import hashlib,json,plistlib,subprocess,sys,zipfile
ROOT=Path(__file__).resolve().parents[1]
app=Path(sys.argv[1]).resolve()
assert app.is_dir() and app.name=='Ziwei.app'
info=plistlib.loads((app/'Info.plist').read_bytes())
assert info['CFBundleIdentifier']=='org.local.ziweidoushu'
assert info['CFBundleShortVersionString']==json.loads((ROOT/'package.json').read_text())['version']
assert 'UILaunchScreen' in info,'Missing launch configuration would cause legacy letterboxing'
assert 'iPhoneOS' in info.get('CFBundleSupportedPlatforms',[]),'Refusing simulator application'
for name in ['index.html','app.js','app.css','notices.txt']:
    assert (app/'Web'/name).is_file(),'Bundled offline file missing: '+name
assert (app/'web-bootstrap.js').is_file()
assert not (app/'embedded.mobileprovision').exists(),'This workflow must not embed a signing profile'
executable=(app/info['CFBundleExecutable']).read_bytes()
assert b'CI_SAMPLE' not in executable and b'--ci-smoke-home' not in executable,'DEBUG probe must not ship in Release'
output=ROOT/'dist';output.mkdir(exist_ok=True)
ipa=output/'Ziwei-1.0.0-unsigned-iphoneos.ipa'
with zipfile.ZipFile(ipa,'w',zipfile.ZIP_DEFLATED) as archive:
    for file in sorted(app.rglob('*')):
        assert not file.is_symlink(),'Unexpected bundle symlink'
        if file.is_file():archive.write(file,'Payload/'+app.name+'/'+str(file.relative_to(app)))
report={'artifact':ipa.name,'platform':'iPhoneOS','architecture':subprocess.check_output(['lipo','-archs',str(app/info['CFBundleExecutable'])],text=True).strip(),'bundleIdentifier':info['CFBundleIdentifier'],'version':info['CFBundleShortVersionString'],'signedForInstallation':False,'installableAsDownloaded':False,'requiresSigningAndProvisioning':True,'includesUserCredentials':False,'bytes':ipa.stat().st_size,'sha256':hashlib.sha256(ipa.read_bytes()).hexdigest()}
assert 'arm64' in report['architecture']
(output/'build-report.json').write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps(report,indent=2))
