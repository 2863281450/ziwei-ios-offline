import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { BirthFormState } from '@/components/BirthForm';
import type { BirthInfo, Palace, ZiweiChart } from '@/lib/ziwei/types';
import { generateChart, type LunarMonthPolicy } from '@/lib/ziwei/algorithm';
import { DEFAULT_LEAP_MONTH } from '@/lib/ziwei/school-config';
import { emptyChartStore, loadChartStore, writeChartStore, upsertSavedChart, selectSavedChart, removeSavedChart, rebuildSavedChart, SAVED_CHARTS_KEY, type SavedChart } from '@/lib/saved-charts';
import IosBirthForm, { createBirthDraft } from './IosBirthForm';
import IosSettings from './IosSettings';
import IosInsight from './IosInsight';
import IosChart from './IosChart';
import IosLibrary from './IosLibrary';
import { BottomSheet, Button, Icon, IconButton, InlineMessage, Section, Segmented, Spinner, Switch } from './ui';
import { useIosPreferences, haptic, type Appearance } from './preferences';
import type { AppTab, SelectedSiHua, TimeView } from './contracts';

const tabs: { id: AppTab; title: string; icon: string; subtitle: string }[] = [
  { id:'chart',title:'命盘',icon:'chart',subtitle:'从一张命盘，认识自己。' },
  { id:'library',title:'命盘库',icon:'library',subtitle:'你的记录，安静保存在本机。' },
  { id:'insight',title:'AI 解读',icon:'sparkles',subtitle:'带着具体的问题，继续探索。' },
  { id:'settings',title:'设置',icon:'settings',subtitle:'把应用调成你喜欢的样子。' },
];
type PendingAction = { kind:'new' } | { kind:'open'; id:string } | { kind:'cancel-edit' } | { kind:'exit' };
export function editingDraftForChart(chart: ZiweiChart, raw?: BirthFormState): BirthFormState {
  if (raw) return { ...raw };
  const info=chart.birthInfo, original=info.origInput;
  return createBirthDraft({ name:info.name||'',gender:info.gender,province:info.province||'',city:info.city||'',longitude:info.longitude??120,
    year:original?String(original.year):'',month:original?String(original.month):'',day:original?String(original.day):'',
    clockHour:original?String(original.clockHour):'',clockMinute:original?String(original.clockMinute):'',unknownTime:!original });
}
export function generatePreservingPolicy(info: BirthInfo, previous?: BirthInfo) {
  const policy=(previous as (BirthInfo & { leapMonthPolicy?: LunarMonthPolicy }) | undefined)?.leapMonthPolicy;
  if (policy!==undefined && !['split','next-month','prev-month','origin-month'].includes(policy)) throw new Error('原命盘闰月口径无效，不能静默更改。');
  return generateChart(info,{leapMonth:policy??DEFAULT_LEAP_MONTH});
}
function draftSignature(form?: BirthFormState) { return form ? JSON.stringify([form.name,form.year,form.month,form.day,form.clockHour,form.clockMinute,form.unknownTime,form.province,form.city,form.longitude,form.gender]) : ''; }
export default function App() {
  const { preferences, update, reducedMotion, systemReducedMotion } = useIosPreferences();
  const initialTab: AppTab = typeof window !== 'undefined' && window.location.pathname === '/ai-settings' ? 'settings' : 'chart';
  const [tab, setTab] = useState<AppTab>(initialTab);
  const [visited, setVisited] = useState<Record<AppTab,boolean>>({ chart:true, library:true, insight:false, settings:initialTab==='settings' });
  const [store, setStore] = useState(emptyChartStore);
  const [ready, setReady] = useState(false);
  const [storageReady, setStorageReady] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [chart, setChart] = useState<ZiweiChart | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const savedIdRef = useRef<string | null>(null); savedIdRef.current=savedId;
  const [chartDirty, setChartDirty] = useState(false);
  const [activeForm, setActiveForm] = useState<BirthFormState | undefined>();
  const [draft, setDraft] = useState(createBirthDraft);
  const draftBaseline = useRef(draftSignature(draft));
  const [draftChanged, setDraftChanged] = useState(false);
  const [draftKey, setDraftKey] = useState(0);
  const [formOpen, setFormOpen] = useState(true);
  const editId = useRef<string | null>(null);
  const editingSource = useRef<BirthInfo | undefined>(undefined);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveTitle, setSaveTitle] = useState('');
  const [saveError, setSaveError] = useState('');
  const [pending, setPending] = useState<PendingAction | null>(null);
  const afterSave = useRef<PendingAction | null>(null);
  const [session, setSession] = useState(0);
  const [view, setView] = useState<TimeView>('mingpan');
  const [currentYear, setCurrentYear] = useState(() => new Date().getFullYear());
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [selectedPalace, setSelectedPalace] = useState<Palace | null>(null);
  const [selectedSiHua, setSelectedSiHua] = useState<SelectedSiHua | null>(null);
  const [draftRevision, setDraftRevision] = useState(0);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [keyboard, setKeyboard] = useState(false);
  const scrollPositions = useRef<Record<AppTab,number>>({ chart:0, library:0, insight:0, settings:0 });
  const tabRef = useRef(tab); tabRef.current=tab;
  const back = useRef<() => boolean>(() => false);

  const setFormDraft = useCallback((form: BirthFormState) => { setDraft(form); setDraftChanged(draftSignature(form)!==draftBaseline.current); }, []);
  function selectTab(next: AppTab) {
    if (next === tabRef.current) return;
    scrollPositions.current[tabRef.current] = window.scrollY;
    haptic('selection'); setTab(next); setVisited(previous => ({ ...previous,[next]:true }));
    requestAnimationFrame(() => window.scrollTo({ top:scrollPositions.current[next],behavior:'instant' as ScrollBehavior }));
  }
  function resetTime() { setView('mingpan'); setYear(new Date().getFullYear()); setSelectedPalace(null); setSelectedSiHua(null); }
  function apply(next: ZiweiChart, form: BirthFormState | undefined, id: string | null, title: string, dirty = false) {
    setChart(next); setActiveForm(form); setSavedId(id); savedIdRef.current=id; setSaveTitle(title);
    setChartDirty(dirty); setFormOpen(false); setDraftChanged(false); editingSource.current=undefined; editId.current=null;
    if (form) { setDraft({ ...form }); draftBaseline.current=draftSignature(form); }
    resetTime(); setSession(value=>value+1); scrollPositions.current.chart=0;
  }
  useEffect(() => {
    try {
      const restored=loadChartStore(localStorage); setStore(restored); setStorageReady(true);
      const record=restored.records.find(item=>item.id===restored.activeId);
      if (record) apply(rebuildSavedChart(record),record.formData,record.id,record.title);
    } catch (failure) { setError(`本机存盘暂时无法读取，已有数据未改动。${failure instanceof Error ? failure.message : ''}`); }
    setReady(true);
  }, []);
  useEffect(() => {
    const refresh=()=>setCurrentYear(new Date().getFullYear());
    const changed=(event:StorageEvent)=>{
      if (event.key!==SAVED_CHARTS_KEY && event.key!==null) return;
      try { const latest=loadChartStore(localStorage); setStore(latest); setStorageReady(true);
        if (savedIdRef.current && !latest.records.some(record=>record.id===savedIdRef.current)) { setSavedId(null); savedIdRef.current=null; setChartDirty(true); setToast('这张存盘已在其他页面删除，本页暂时保留命盘。'); }
      } catch { setStorageReady(false); setError('存盘资料无法读取，已有数据未覆盖。'); }
    };
    window.addEventListener('focus',refresh); document.addEventListener('visibilitychange',refresh); window.addEventListener('storage',changed);
    return()=>{window.removeEventListener('focus',refresh); document.removeEventListener('visibilitychange',refresh); window.removeEventListener('storage',changed);};
  }, []);
  useEffect(() => { if (!toast) return; const timer=setTimeout(()=>setToast(''),3200); return()=>clearTimeout(timer); }, [toast]);
  useEffect(() => {
    let fullHeight=window.innerHeight;
    const measure=()=>{ const input=/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || ''); fullHeight=Math.max(fullHeight,window.innerHeight); setKeyboard(input && window.innerHeight < fullHeight-120); };
    window.addEventListener('resize',measure); window.visualViewport?.addEventListener('resize',measure); document.addEventListener('focusin',measure); document.addEventListener('focusout',measure);
    return()=>{window.removeEventListener('resize',measure);window.visualViewport?.removeEventListener('resize',measure);document.removeEventListener('focusin',measure);document.removeEventListener('focusout',measure);};
  }, []);
  useEffect(() => {
    const target=window as unknown as { __ziweiUiBack?:()=>boolean };
    target.__ziweiUiBack=()=>back.current();
    return()=>{delete target.__ziweiUiBack;};
  }, []);
  back.current=()=>{
    const dismiss=document.querySelector<HTMLButtonElement>('[data-ios-sheet-close]');
    if (dismiss) { dismiss.click(); return true; }
    if (tabRef.current!=='chart') { selectTab('chart'); return true; }
    if (formOpen && chart) { cancelEditing(); return true; }
    if (chartDirty || (formOpen && draftChanged)) { setPending({kind:'exit'}); return true; }
    return false;
  };
  function clearActiveMarker() {
    if (!storageReady) return;
    try { const latest=loadChartStore(localStorage); const next={...latest,activeId:null}; writeChartStore(localStorage,next);setStore(next); }
    catch { setError('未能清除自动恢复选择，刷新可能恢复之前的命盘；存盘未删除。'); }
  }
  function execute(action:PendingAction) {
    if (action.kind==='exit') { const native=(window as unknown as {ZiweiNative?:{closeApp?:()=>void}}).ZiweiNative;if(native?.closeApp)native.closeApp();else setToast('已确认退出，可使用系统主页离开。');return; }
    if (action.kind==='cancel-edit') { setFormOpen(false);setDraftChanged(false);if(activeForm){setDraft({...activeForm});draftBaseline.current=draftSignature(activeForm);}return; }
    if (action.kind==='open') { const record=store.records.find(item=>item.id===action.id); if(record)openRecord(record); return; }
    clearActiveMarker(); const blank=createBirthDraft(); setDraft(blank);draftBaseline.current=draftSignature(blank);setDraftChanged(false);setDraftKey(value=>value+1);
    setChart(null);setActiveForm(undefined);setSavedId(null);savedIdRef.current=null;setChartDirty(false);setSaveTitle('');setFormOpen(true);editId.current=null;editingSource.current=undefined;setSession(value=>value+1);resetTime();selectTab('chart');window.scrollTo({top:0});
  }
  function request(action:PendingAction) { if (chartDirty || (formOpen&&draftChanged)) setPending(action); else execute(action); }
  function openRecord(candidate:SavedChart) {
    try {
      const latest=loadChartStore(localStorage); const record=latest.records.find(item=>item.id===candidate.id);
      if(!record)throw new Error('存盘已不存在，请重新打开命盘库。');
      const nextChart=rebuildSavedChart(record);
      try { const next=selectSavedChart(latest,record.id);writeChartStore(localStorage,next);setStore(next);setError(''); }
      catch { setStore(latest);setError('命盘已打开，但未能记住本次选择，刷新可能恢复之前的命盘。'); }
      apply(nextChart,record.formData,record.id,record.title);selectTab('chart');haptic('success');
    } catch(failure){setError(failure instanceof Error?failure.message:'打开失败，原存盘未改动。');}
  }
  function generated(info:BirthInfo,raw:BirthFormState) {
    try { const next=generatePreservingPolicy(info,editingSource.current);const existing=editId.current&&store.records.find(record=>record.id===editId.current);
      apply(next,{...raw},existing?existing.id:null,(info.name?.trim() || `${raw.year}.${raw.month}.${raw.day}`).slice(0,80),true);setError('');setToast('命盘已生成，保存后下次可直接打开。');window.scrollTo({top:0,behavior:reducedMotion?'instant' as ScrollBehavior:'smooth'});
    }catch{setError('排盘失败，请检查出生日期和时间。');}
  }
  function cancelEditing() { if(draftChanged)setPending({kind:'cancel-edit'});else setFormOpen(false); }
  function editCurrent() {
    if(!chart)return;
    const raw=editingDraftForChart(chart,activeForm);setDraft(raw);draftBaseline.current=draftSignature(raw);setDraftChanged(false);setDraftKey(value=>value+1);setFormOpen(true);editId.current=savedId;editingSource.current=chart.birthInfo;
    if(!activeForm&&!chart.birthInfo.origInput)setToast('旧盘没有原始生日时分，已保留性别和称呼，请重新确认出生信息。');window.scrollTo({top:0,behavior:'smooth'});
  }
  function saveCurrent():boolean {
    if(!chart || !storageReady)return false;
    try { const latest=loadChartStore(localStorage);const existing=savedIdRef.current&&latest.records.some(record=>record.id===savedIdRef.current)?savedIdRef.current:undefined;
      const result=upsertSavedChart(latest,{...(existing?{id:existing}:{}),title:saveTitle,birthInfo:chart.birthInfo,...(activeForm?{formData:activeForm}:{})});
      writeChartStore(localStorage,result.store);setStore(result.store);setSavedId(result.record.id);savedIdRef.current=result.record.id;setSaveTitle(result.record.title);setChartDirty(false);setSaveError('');setError('');setSaveOpen(false);setToast('已存到命盘库，刷新后会自动恢复。');haptic('success');
      const action=afterSave.current;afterSave.current=null;if(action)execute(action);return true;
    }catch(failure){setSaveError(`保存失败，原数据未覆盖。${failure instanceof Error?failure.message:''}`);return false;}
  }
  function deleteRecord(id:string):boolean {
    try { const next=removeSavedChart(loadChartStore(localStorage),id);writeChartStore(localStorage,next);setStore(next);setError('');if(savedIdRef.current===id){setSavedId(null);savedIdRef.current=null;setChartDirty(true);}setToast('已删除本机存盘，其他记录未改变。');return true; }
    catch(failure){setError(`删除失败，原数据未改动。${failure instanceof Error?failure.message:''}`);return false;}
  }
  function renameRecord(record:SavedChart,title:string):boolean {
    try { const latest=loadChartStore(localStorage);const current=latest.records.find(item=>item.id===record.id);if(!current)throw new Error('存盘已不存在。');
      const result=upsertSavedChart(latest,{id:current.id,title,birthInfo:current.birthInfo,...(current.formData?{formData:current.formData}:{})});
      // Renaming a library row should not silently change which chart restores on startup.
      result.store.activeId=latest.activeId;writeChartStore(localStorage,result.store);setStore(result.store);if(savedIdRef.current===record.id)setSaveTitle(result.record.title);setToast('名称已更新。');setError('');return true;
    }catch(failure){setError(`重命名失败，原数据未覆盖。${failure instanceof Error?failure.message:''}`);return false;}
  }
  function changeView(next:TimeView){setView(next);setSelectedPalace(null);setSelectedSiHua(null);}
  function changeYear(next:number){setYear(next);setSelectedPalace(null);setSelectedSiHua(null);}
  function askPalace(palace:Palace){setSelectedPalace(palace);setSelectedSiHua(null);setDraftRevision(value=>value+1);selectTab('insight');}
  function askSiHua(value:SelectedSiHua){setSelectedSiHua(value);setSelectedPalace(null);setDraftRevision(revision=>revision+1);selectTab('insight');}
  const page=tabs.find(item=>item.id===tab)!;
  const unsubmittedDraft = formOpen && draftChanged;
  const appearance=<Section title="外观与交互" footer="跟随系统明暗模式；减少动态效果与透明度设置随时可改。">
    <div className="ios-row" style={{display:'block'}}><div className="ios-appearance-preview" aria-hidden="true"><span/><span/><span/></div><Segmented<Appearance> value={preferences.appearance} onChange={value=>update('appearance',value)} label="外观模式" options={[{value:'system',label:'跟随系统'},{value:'light',label:'浅色',icon:'sun'},{value:'dark',label:'深色',icon:'moon'}]}/></div>
    <div className="ios-row"><div className="ios-row-main"><div className="ios-row-title">减少动态效果</div><div className="ios-row-detail">{systemReducedMotion?'系统已开启，应用会同步遵循。':'使用淡入代替位移和弹簧动画。'}</div></div><Switch label="减少动态效果" checked={reducedMotion} disabled={systemReducedMotion} onChange={value=>update('reduceMotion',value)}/></div>
    <div className="ios-row"><div className="ios-row-main"><div className="ios-row-title">减少透明度</div><div className="ios-row-detail">让导航和弹层背景更加清晰。</div></div><Switch label="减少透明度" checked={preferences.reduceTransparency} onChange={value=>update('reduceTransparency',value)}/></div>
    <div className="ios-row"><div className="ios-row-main"><div className="ios-row-title">触感反馈</div><div className="ios-row-detail">轻触控件时反馈，遵循系统设置。</div></div><Switch label="触感反馈" checked={preferences.haptics} onChange={value=>update('haptics',value)}/></div>
  </Section>;
  const rawDate=activeForm?`${activeForm.year}.${activeForm.month}.${activeForm.day}`:chart?`${chart.birthInfo.year}.${chart.birthInfo.month}.${chart.birthInfo.day}`:'';
  return <div className="ios-app" data-keyboard={keyboard} data-tab={tab}>
    <header className="ios-navbar"><div className="ios-navbar-inner"><div className="ios-brand"><span className="ios-brand-mark"><Icon name="sparkles" size={22}/></span><span>紫微</span></div><div className="ios-navbar-actions"><IconButton label="新建命盘" icon="plus" onClick={()=>request({kind:'new'})}/><IconButton label="打开设置" icon="settings" onClick={()=>selectTab('settings')}/></div></div></header>
    <main>
      <div className="ios-page"><div className="ios-page-heading"><div><h1>{page.title}</h1><p>{page.subtitle}</p></div>{tab==='library'&&<span className="ios-badge">本机 · 离线</span>}</div>{error&&<InlineMessage tone="error">{error}</InlineMessage>}</div>
      <motion.section hidden={tab!=='chart'} className="ios-page" style={{paddingTop:0}} animate={{opacity:tab==='chart'?1:0,y:tab==='chart'?0:5}} transition={{duration:reducedMotion?0:.18}} aria-label="命盘页面">
        {!ready?<div className="ios-empty"><Spinner label="正在恢复本机命盘"/></div>:formOpen||!chart?<div className="ios-form-container">
          {!chart&&<div className="ios-welcome"><span className="ios-welcome-mark" aria-hidden="true"><Icon name="sparkles" size={150}/></span><span className="ios-eyebrow">你的私人星图</span><h2>从你的时刻开始。</h2><p>输入出生信息，即可离线生成命盘。<br/>不用联网，也不用先配置模型。</p><div className="ios-welcome-meta"><span><Icon name="shield" size={13}/>仅存本机</span><span><Icon name="chart" size={13}/>离线排盘</span></div></div>}
          {chart&&<Button variant="plain" icon="chevron-left" onClick={cancelEditing}>返回当前命盘</Button>}
          <IosBirthForm draftKey={draftKey} initialData={draft} onDraftChange={setFormDraft} onSubmit={generated} submitLabel={chart?'重新生成命盘':'生成我的命盘'}/>
        </div>:<>
          <div className="ios-chart-summary"><span className="ios-avatar">{(saveTitle||chart.birthInfo.name||'命').slice(0,1)}</span><div className="ios-chart-summary-main"><h2>{saveTitle||chart.birthInfo.name||'我的命盘'}</h2><p>{rawDate} · {chart.birthInfo.gender==='male'?'男命':'女命'}{activeForm?.unknownTime?' · 时辰不详':''}</p></div><span className="ios-badge"><Icon name={chartDirty?'clock':'check'} size={12}/>{chartDirty?'未保存':'已存盘'}</span></div>
          <div className="ios-chart-workspace"><div className="ios-chart-side"><div className="ios-chart-actions"><Button icon="library" disabled={!storageReady} onClick={()=>{setSaveError('');afterSave.current=null;setSaveOpen(true);}}>保存</Button><Button icon="edit" variant="secondary" onClick={editCurrent}>修改</Button><Button icon="sparkles" variant="secondary" onClick={()=>selectTab('insight')}>解读</Button></div>
            {chartDirty&&<p className="ios-caption" style={{margin:'-8px 3px 20px'}}>这次的命盘尚未保存。保存后，下次打开会自动恢复。</p>}
            <Section title="命盘概览"><div className="ios-row"><span className="ios-row-icon"><Icon name="person" size={19}/></span><div className="ios-row-main"><div className="ios-row-title">{chart.wuxingJuName}</div><div className="ios-row-detail">{chart.yinYangGender || ''} · 虚岁 {chart.currentAge}</div></div></div><div className="ios-row"><span className="ios-row-icon"><Icon name="star" size={18}/></span><div className="ios-row-main"><div className="ios-row-title">命主 {chart.mingZhu||'—'}</div><div className="ios-row-detail">身主 {chart.shenZhu||'—'}</div></div></div></Section>
          </div><div><IosChart key={`board-${session}`} chart={chart} timeView={view} selectedYear={year} currentYear={currentYear} onViewChange={changeView} onYearChange={changeYear} onAskPalace={askPalace} onAskSiHua={askSiHua}/></div></div>
        </>}
      </motion.section>
      <section hidden={tab!=='library'} className="ios-page" style={{paddingTop:0}} aria-label="命盘库页面"><IosLibrary records={store.records} currentId={savedId} disabled={!storageReady} onOpen={record=>request({kind:'open',id:record.id})} onDelete={deleteRecord} onRename={renameRecord} onNew={()=>request({kind:'new'})}/></section>
      {visited.insight&&<section hidden={tab!=='insight'} className="ios-page ios-insight-page" style={{paddingTop:0}} aria-label="AI 解读页面"><IosInsight key={`insight-${session}`} chart={chart} timeContext={{view,selectedYear:year,currentYear}} active={tab==='insight'} selectedPalace={selectedPalace} selectedSiHua={selectedSiHua} draftRevision={draftRevision} settingsRevision={settingsRevision} onOpenSettings={()=>selectTab('settings')} onShowCurrentYear={()=>{changeYear(currentYear);changeView('liunian');}}/>{!chart&&<div style={{textAlign:'center'}}><Button variant="secondary" onClick={()=>selectTab('chart')}>先生成命盘</Button></div>}</section>}
      {visited.settings&&<section hidden={tab!=='settings'} className="ios-page ios-settings-page" style={{paddingTop:0}} aria-label="设置页面"><IosSettings active={tab==='settings'} onSaved={()=>{setSettingsRevision(value=>value+1);setToast('模型配置已安全保存。');}} appearance={appearance}/><p className="ios-about-version">紫微排盘 1.0.0 iOS<br/>iPhone 离线独立版</p></section>}
    </main>
    <p className="ios-page-note">传统文化解读，仅供参考。<br/>不是医疗诊断、投资建议或确定预测。</p>
    <nav className="ios-tabbar" aria-label="主要功能">{tabs.map(item=><button key={item.id} type="button" aria-current={tab===item.id?'page':undefined} className={tab===item.id?'is-active':''} onClick={()=>selectTab(item.id)}>{tab===item.id&&<motion.span className="ios-tab-highlight" layoutId="main-tab-pill" transition={reducedMotion?{duration:0}:{type:'spring',stiffness:480,damping:38}}/>}<Icon name={item.icon} size={23}/><span>{item.title}</span></button>)}</nav>
    <AnimatePresence>{toast&&<motion.div key={toast} className="ios-toast" role="status" initial={{opacity:0,y:-10,scale:.97}} animate={{opacity:1,y:0,scale:1}} exit={{opacity:0,y:-8}} transition={{duration:reducedMotion?0:.18}}><Icon name="check" size={18}/>{toast}</motion.div>}</AnimatePresence>
    <BottomSheet open={saveOpen} onClose={()=>{setSaveOpen(false);afterSave.current=null;}} title={savedId?'保存命盘修改':'保存到命盘库'} description="只保存在本应用，不上传云端。以后打开会自动恢复。" footer={<Button icon="check" disabled={!saveTitle.trim()||!storageReady} onClick={saveCurrent}>保存命盘</Button>}>
      {saveError&&<InlineMessage tone="error">{saveError}</InlineMessage>}<label className="ios-sheet-label" htmlFor="save-chart-name">命盘名称</label><input id="save-chart-name" aria-label="存盘名称" data-autofocus className="ios-sheet-field" value={saveTitle} maxLength={80} onChange={event=>setSaveTitle(event.target.value)}/><p className="ios-caption" style={{marginTop:13}}>卸载应用或清除本应用数据会丢失存盘。AI 对话不随命盘保存。</p>
    </BottomSheet>
    <BottomSheet open={!!pending} onClose={()=>setPending(null)} title="还有未保存的内容" description={unsubmittedDraft?'这次输入尚未生成命盘。请先返回输入并生成后再保存，或明确放弃这次输入。':'继续前，可以先把当前命盘保存到本机。'} footer={<Button variant="secondary" onClick={()=>{setPending(null);if(unsubmittedDraft)selectTab('chart');}}>{unsubmittedDraft?'返回输入':'留在这里'}</Button>}>
      <div className="ios-action-list">{chart&&!unsubmittedDraft&&<button type="button" disabled={!storageReady} onClick={()=>{afterSave.current=pending;setPending(null);setSaveError('');setSaveOpen(true);}}><Icon name="library"/>保存后继续</button>}<button type="button" className="is-danger" onClick={()=>{const action=pending;setPending(null);if(action)execute(action);}}><Icon name="arrow-right"/>{pending?.kind==='exit'?'放弃并退出':pending?.kind==='cancel-edit'?'放弃这次修改':'不保存，继续'}</button></div>
    </BottomSheet>
  </div>;
}
