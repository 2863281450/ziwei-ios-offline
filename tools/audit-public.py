#!/usr/bin/env python3
"""Fail closed on anything outside the public source allowlist. Never inspect external credential stores."""
from pathlib import Path
import os,re,json,hashlib,plistlib
ROOT=Path(__file__).resolve().parents[1]
SKIP_DIRS={'.git','node_modules','build','dist','verification','.build','.swiftpm','__pycache__'}
ROOT_FILES={'package.json','package-lock.json','tsconfig.json','tsconfig.pwa.json','LICENSE','README.md','.gitignore'}
PREFIXES={'source','web','ios','pwa','tools','tests','.github'}
TEXT_SUFFIXES={'.swift','.ts','.tsx','.css','.json','.md','.js','.mjs','.py','.yml','.yaml','.plist','.xcprivacy','.txt'}
FORBIDDEN_SUFFIXES={'.p12','.p8','.pem','.key','.jks','.mobileprovision','.ipa','.apk','.cer','.crt'}
SECRETS=[re.compile(rb'gh[pousr]_[A-Za-z0-9]{20,}'),re.compile(rb'github_pat_[A-Za-z0-9_]{20,}'),re.compile(rb'sk-[A-Za-z0-9_-]{24,}'),re.compile(rb'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----')]
def public_files():
    result=[]
    for base,dirs,files in os.walk(ROOT):
        base=Path(base)
        dirs[:]=[name for name in dirs if name not in SKIP_DIRS]
        for name in list(dirs):
            directory=base/name
            if directory.relative_to(ROOT).as_posix()=='ios/Resources/Web':dirs.remove(name)
            elif directory.is_symlink():raise RuntimeError('Source directory symlink is not allowed')
        for name in files:
            path=base/name;relative=path.relative_to(ROOT);parts=relative.parts
            assert not path.is_symlink(),'Source file symlink is not allowed'
            assert not any(part.lower() in {'.local','.signing','.dsh','.env'} for part in parts),'Private path blocked'
            assert path.suffix.lower() not in FORBIDDEN_SUFFIXES and not name.startswith('.env'),'Credential/build artifact blocked'
            if len(parts)==1:assert name in ROOT_FILES,'Unrecognized root file: '+name
            else:
                assert parts[0] in PREFIXES,'Unrecognized source directory'
                assert path.suffix in TEXT_SUFFIXES or ((parts[0]=='ios' and 'Assets.xcassets' in parts or parts[:2]==('pwa','icons')) and path.suffix=='.png'),'Unrecognized source file: '+str(relative)
            data=path.read_bytes();assert len(data)<4*1024*1024,'Unexpectedly large source file'
            if path.suffix!='.png':
                data.decode('utf-8')
                assert not any(pattern.search(data) for pattern in SECRETS),'Possible credential detected; inspect privately, do not publish'
            result.append(path)
    return sorted(result)
def audit():
    files=public_files()
    workflow=(ROOT/'.github/workflows/ios-build.yml').read_text()
    assert 'workflow_dispatch:' in workflow and 'runs-on: macos-15' in workflow
    assert not re.search(r'^\s*(schedule|pull_request|push):',workflow,re.M),'Unexpected automatic/recurring build trigger'
    assert 'contents: read' in workflow and 'persist-credentials: false' in workflow
    assert 'secrets.' not in workflow and 'CODE_SIGNING_ALLOWED=NO' in workflow
    pages=ROOT/'.github/workflows/web-deploy.yml'
    if pages.is_file():
        deployment=pages.read_text()
        assert 'workflow_dispatch:' in deployment and 'runs-on: ubuntu-latest' in deployment
        assert not re.search(r'^\s*(schedule|pull_request|push):',deployment,re.M)
        assert 'secrets.' not in deployment and 'pages: write' in deployment and 'id-token: write' in deployment
    package=json.loads((ROOT/'package.json').read_text())
    assert package['private'] is True
    info=plistlib.loads((ROOT/'ios/Info.plist').read_bytes())
    project=(ROOT/'ios/project.yml').read_text()
    assert info['CFBundleShortVersionString']==package['version'] and 'UILaunchScreen' in info
    assert 'INFOPLIST_FILE: Info.plist' in project and not re.search(r'^\s+info:',project,re.M),'Do not let XcodeGen overwrite the maintained launch/privacy Info.plist'
    return {'publicFileCount':len(files),'privateFilesIncluded':False,'appleCredentialsRequiredForUnsignedBuild':False,'realAIRequests':0,'manualStandardMacOSRunner':True,'files':[{'path':path.relative_to(ROOT).as_posix(),'sha256':hashlib.sha256(path.read_bytes()).hexdigest()} for path in files]}
if __name__=='__main__':
    result=audit();print('Public source audit passed:',result['publicFileCount'],'files; no credential/build/profile paths or token-like literals detected.')
