#!/usr/bin/env python3
"""Run a fresh, isolated iPhone simulator. App DEBUG probes use synthetic data and no API credentials."""
from pathlib import Path
import json,re,subprocess,sys,time
ROOT=Path(__file__).resolve().parents[1]
APP=Path(sys.argv[1]).resolve()
assert APP.is_dir() and APP.name=='Ziwei.app'
def run(*arguments):return subprocess.check_output([str(item) for item in arguments],text=True).strip()
def sim(*arguments):return run('xcrun','simctl',*arguments)
available=json.loads(sim('list','devices','available','-j'))['devices']
candidates=[(runtime,device) for runtime,devices in available.items() if '.iOS-' in runtime for device in devices if device.get('isAvailable',True) and device['name'].startswith('iPhone')]
assert candidates,'No iPhone simulator runtime installed'
candidates.sort(key=lambda value:tuple(map(int,re.findall(r'\d+',value[0]))),reverse=True)
runtime,reference=candidates[0]
type_id=reference.get('deviceTypeIdentifier')
if not type_id:
    type_id=next(item['identifier'] for item in json.loads(sim('list','devicetypes','-j'))['devicetypes'] if item['name']==reference['name'])
udid=sim('create','Ziwei-CI-Isolated',type_id,runtime)
assert re.fullmatch(r'[A-Fa-f0-9-]{36}',udid)
output=ROOT/'verification';output.mkdir(exist_ok=True)
report={'runtime':runtime,'device':reference['name'],'syntheticDataOnly':True,'realAIRequests':0,'phases':[]}
try:
    sim('boot',udid)
    subprocess.run(['xcrun','simctl','bootstatus',udid,'-b'],check=True,timeout=180)
    sim('install',udid,APP)
    container=Path(sim('get_app_container',udid,'org.local.ziweidoushu','data')).resolve()
    assert udid.lower() in str(container).lower()
    for phase in ['home','chart']:
        sim('launch',udid,'org.local.ziweidoushu','--ci-smoke-'+phase)
        proof=container/'Library/Application Support/Ziwei'/('ci-'+phase+'.json')
        deadline=time.monotonic()+90
        while not proof.is_file() and time.monotonic()<deadline:time.sleep(.3)
        assert proof.is_file(),'WK rendering/storage probe timed out: '+phase
        result=json.loads(proof.read_text())
        assert result.get('ok') is True,phase+' probe failed: '+json.dumps(result)
        report['phases'].append(result)
        sim('io',udid,'screenshot',output/('simulator-'+phase+'.png'))
        sim('terminate',udid,'org.local.ziweidoushu')
    report['passed']=True
finally:
    if not report.get('passed',False):
        try:sim('io',udid,'screenshot',output/'simulator-failure.png')
        except subprocess.CalledProcessError:pass
    (output/'simulator-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
    try:sim('shutdown',udid)
    except subprocess.CalledProcessError:pass
print(json.dumps(report,ensure_ascii=False,indent=2))
