#!/usr/bin/env python3
"""Export only audited source; credentials and generated/signed apps are never archive inputs."""
from pathlib import Path
import hashlib,importlib.util,json,shutil,subprocess,zipfile
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('public_audit',ROOT/'tools/audit-public.py');audit=importlib.util.module_from_spec(spec);spec.loader.exec_module(audit)
report=audit.audit();files=audit.public_files()
proofFile=ROOT/'verification/cloud-final.json'
proof=json.loads(proofFile.read_text()) if proofFile.is_file() else {}
verified=False
if proof.get('conclusion')=='success' and (ROOT/'.git').is_dir():
    paths=['ios','web','source','package.json','package-lock.json','tsconfig.json','.github/workflows']
    clean=subprocess.run(['git','diff','--quiet',proof['headSha'],'--',*paths],cwd=ROOT).returncode==0
    untracked=subprocess.check_output(['git','ls-files','--others','--exclude-standard','--',*paths],cwd=ROOT,text=True).strip()
    verified=clean and not untracked
output=ROOT/'dist';output.mkdir(exist_ok=True)
archive=output/'Ziwei-iOS-1.0.0-source.zip'
with zipfile.ZipFile(archive,'w',zipfile.ZIP_DEFLATED) as package:
    for file in files:package.write(file,'ziwei-ios/'+file.relative_to(ROOT).as_posix())
    package.writestr('ziwei-ios/tools/source-package.json',json.dumps({'kind':'source project, NOT an installable IPA','containsSigningIdentity':False,'nativeMacOSBuildVerified':verified,'nativeBuildEvidence':proof.get('url') if verified else None,'requiresSigningForInstallation':True,'publicFileCount':len(files),'fileHashes':report['files']},ensure_ascii=False,indent=2)+'\n')
folder=Path('/sdcard/Download/DSH-Go');folder.mkdir(parents=True,exist_ok=True)
assert folder.resolve().is_relative_to(Path('/sdcard/Download').resolve())
digest=hashlib.sha256(archive.read_bytes()).hexdigest()
target=folder/'紫微排盘-iOS工程-1.0.0.zip'
if target.exists() and hashlib.sha256(target.read_bytes()).hexdigest()!=digest:target=folder/('紫微排盘-iOS工程-1.0.0-'+digest[:8]+'.zip')
if not target.exists():
    with archive.open('rb') as source,target.open('xb') as destination:shutil.copyfileobj(source,destination)
assert hashlib.sha256(target.read_bytes()).hexdigest()==digest
print(json.dumps({'sourcePackage':str(target),'sha256':digest,'bytes':target.stat().st_size,'notAnIPA':True,'containsPrivateUserData':False,'cloudBuild':proof.get('url') if verified else 'not yet verified for this source tree'},ensure_ascii=False,indent=2))
