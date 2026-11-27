import { useEffect, useMemo, useState } from 'react';
import type { Palace, SiHua } from '@/lib/ziwei/types';
import { BRANCHES, PALACE_NAMES_ORDER, STEMS } from '@/lib/ziwei/constants';
import { getAnnualPalaceName, MIN_FLOW_YEAR, MAX_FLOW_YEAR } from '@/lib/ziwei/annual-context';
import { getDaXianIndexForYear } from '@/lib/ziwei/yunxian-context';
import { buildStarSiHuaMap, getYearBranchIndex, getYearStemIndex } from '@/lib/ziwei/sihua';
import { boshiShenName, jiangQianShenName, suiQianShenName } from '@/lib/ziwei/shier-shen';
import { BottomSheet, Button, Icon, IconButton, InlineMessage, Section, Segmented } from './ui';
import { haptic } from './preferences';
import type { IosChartProps, TimeView } from './contracts';

export const BRANCH_GRID: Record<number, [number, number]> = { 5:[1,1],6:[1,2],7:[1,3],8:[1,4],4:[2,1],9:[2,4],3:[3,1],10:[3,4],2:[4,1],1:[4,2],0:[4,3],11:[4,4] };
export function relatedBranches(branch: number) { return [branch, (branch + 6) % 12, (branch + 4) % 12, (branch + 8) % 12]; }
function Mark({ value, layer = '本命' }: { value: string; layer?: string }) { return <span className="ios-transformation" data-kind={value} data-layer={layer === '本命' ? 'natal' : 'overlay'} title={`${layer}化${value}`} aria-label={`${layer}化${value}`}>{value}</span>; }
export default function IosChart({ chart, timeView, selectedYear, currentYear, onViewChange, onYearChange, onAskPalace, onAskSiHua }: IosChartProps) {
  const [selected, setSelected] = useState<number | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [yearOpen, setYearOpen] = useState(false);
  const [yearDraft, setYearDraft] = useState(String(selectedYear));
  useEffect(() => { setSelected(null); setDetailOpen(false); }, [timeView, selectedYear]);
  useEffect(() => setYearDraft(String(selectedYear)), [selectedYear]);
  const beforeBirth = selectedYear < chart.lunarInfo.lunarYear;
  const currentDx = chart.daXians[chart.currentDaXianIndex];
  const displayDx = timeView === 'liunian' ? chart.daXians[getDaXianIndexForYear(chart, selectedYear)] : currentDx;
  const dxPalace = currentDx && chart.palaces.find(palace => palace.branch === currentDx.palaceBranch);
  const overlay = useMemo(() => timeView === 'liunian' && !beforeBirth ? buildStarSiHuaMap(getYearStemIndex(selectedYear)) : timeView === 'daxian' && dxPalace ? buildStarSiHuaMap(dxPalace.stem) : {}, [timeView, beforeBirth, selectedYear, dxPalace]);
  const layer = timeView === 'liunian' ? `${selectedYear} 流年` : '当前大限';
  const selectedPalace = chart.palaces.find(palace => palace.branch === selected);
  const related = selected === null ? [] : relatedBranches(selected);
  const anchor = timeView === 'liunian' && !beforeBirth ? getYearBranchIndex(selectedYear) : timeView === 'daxian' && currentDx ? currentDx.palaceBranch : chart.lunarInfo.yearBranch;
  const scopeName = (palace: Palace) => timeView === 'liunian' && !beforeBirth ? getAnnualPalaceName(selectedYear, palace.branch) : timeView === 'daxian' && currentDx ? PALACE_NAMES_ORDER[(currentDx.palaceBranch - palace.branch + 12) % 12] : palace.name;
  const changeYear = (year: number) => { if (Number.isInteger(year) && year >= MIN_FLOW_YEAR && year <= MAX_FLOW_YEAR) { haptic('selection'); onYearChange(year); } };
  const yearValid = /^\d{4}$/.test(yearDraft) && Number(yearDraft) >= MIN_FLOW_YEAR && Number(yearDraft) <= MAX_FLOW_YEAR;
  const shenNames = selectedPalace ? [boshiShenName(chart.lunarInfo.yearStem, chart.birthInfo.gender, selectedPalace.branch), jiangQianShenName(anchor, selectedPalace.branch), suiQianShenName(anchor, selectedPalace.branch)] : [];
  return <>
    <div className="ios-view-toolbar">
      <Segmented<TimeView> value={timeView} onChange={onViewChange} label="命盘时间范围" options={[{ value:'mingpan',label:'本命' },{ value:'daxian',label:'大限' },{ value:'liunian',label:'流年' }]} />
      {timeView === 'liunian' && <div className="ios-year-control">
        <IconButton label="上一流年" icon="chevron-left" disabled={selectedYear <= MIN_FLOW_YEAR} onClick={() => changeYear(selectedYear - 1)} />
        <button type="button" className="ios-year-title" aria-label="选择流年年份" onClick={() => { setYearDraft(String(selectedYear)); setYearOpen(true); }}>{selectedYear}<Icon name="calendar" size={17}/></button>
        <div className="ios-year-controls">{selectedYear !== currentYear && <button type="button" className="ios-year-current" onClick={() => changeYear(currentYear)}>今年</button>}<IconButton label="下一流年" icon="chevron-right" disabled={selectedYear >= MAX_FLOW_YEAR} onClick={() => changeYear(selectedYear + 1)}/></div>
      </div>}
    </div>
    {timeView === 'liunian' && beforeBirth && <InlineMessage>该年度早于出生年度，不显示个人流年和大限。</InlineMessage>}
    {timeView === 'daxian' && !currentDx && <InlineMessage>当前尚未进入已生成的大限范围，不补造大限四化。</InlineMessage>}
    <div className="ios-chart-grid" aria-label="十二宫命盘">
      {chart.palaces.map(palace => {
        const majors = palace.stars.filter(star => star.type === 'major');
        const [row, column] = BRANCH_GRID[palace.branch];
        return <button type="button" key={palace.branch} className={`ios-palace ${palace.isMingGong ? 'is-ming' : ''} ${selected === palace.branch ? 'is-selected' : related.includes(palace.branch) ? 'is-related' : ''}`}
          style={{ gridRow: row, gridColumn: column }} aria-label={`查看${palace.name}详情`} onClick={() => { haptic('selection'); setSelected(palace.branch); setDetailOpen(true); }}>
          <span className="ios-palace-name">{palace.name}{palace.isShenGong && <span className="ios-badge" style={{ padding:'1px 3px',fontSize:8 }}>身</span>}</span>
          <span className="ios-palace-meta">{STEMS[palace.stem]}{BRANCHES[palace.branch]}{palace.daXianAge ? ` · ${palace.daXianAge[0]}–${palace.daXianAge[1]}` : ''}</span>
          {((timeView === 'liunian' && !beforeBirth) || (timeView === 'daxian' && !!currentDx)) && <span className="ios-palace-flow">{timeView === 'liunian' ? '年' : '限'} · {scopeName(palace)}</span>}
          <span className="ios-palace-stars">{majors.length ? majors.map(star => <span className="ios-palace-star" key={star.name}>{star.name}{star.siHua && <Mark value={star.siHua}/>}{overlay[star.name] && <Mark value={overlay[star.name]} layer={layer}/>}</span>) : <span className="ios-palace-empty">空宫{palace.borrowedStars?.length ? <><br/><small>借对宫</small></> : ''}</span>}</span>
          <span className="ios-palace-count">{palace.stars.length} 星曜</span>
        </button>;
      })}
      <div className="ios-chart-center"><div className="ios-chart-center-mark"><Icon name="sparkles" size={29}/></div><h3>{chart.wuxingJuName}</h3><p>{chart.yinYangGender || (chart.birthInfo.gender === 'male' ? '男命' : '女命')} · 当前虚岁 {chart.currentAge}<br/>农历 {chart.lunarInfo.lunarYear} 年<br/>{chart.lunarInfo.isLeapMonth ? '闰' : ''}{Math.abs(chart.lunarInfo.lunarMonth)} 月 {chart.lunarInfo.lunarDay} 日</p><span className="ios-badge">{displayDx ? `${displayDx.startAge}–${displayDx.endAge} 岁大限` : '暂无对应大限'}</span><p>命主 {chart.mingZhu || '—'}<br/>身主 {chart.shenZhu || '—'}</p></div>
    </div>
    <div className="ios-chart-legend">{(['禄','权','科','忌'] as SiHua[]).map(mark => <span key={mark}><Mark value={mark}/>{`化${mark}`}</span>)}</div>
    <p className="ios-chart-helper">轻点宫位展开完整星曜。实线为本命四化，虚线为运限。{timeView === 'liunian' ? '流年按整年口径，不包含流月、流日。' : '主星优先展示，辅星与神煞收进宫位详情。'}</p>
    {selected !== null && <button type="button" className="ios-link-button" onClick={() => setSelected(null)}>取消宫位高亮</button>}
    <BottomSheet open={yearOpen} onClose={() => setYearOpen(false)} title="选择流年" description={`${MIN_FLOW_YEAR}–${MAX_FLOW_YEAR}，切换年份不会自动调用 AI。`} footer={<Button disabled={!yearValid} onClick={() => { changeYear(Number(yearDraft)); setYearOpen(false); }}>完成</Button>}>
      <label className="ios-sheet-label" htmlFor="flow-year-input">年份</label><input id="flow-year-input" aria-label="流年年份" inputMode="numeric" type="number" min={MIN_FLOW_YEAR} max={MAX_FLOW_YEAR} value={yearDraft} onChange={event => setYearDraft(event.target.value)} className="ios-sheet-field"/>
      <div className="ios-year-picker" style={{ marginTop:16 }}>{Array.from({ length:12 },(_, index) => currentYear - 4 + index).filter(year => year >= MIN_FLOW_YEAR && year <= MAX_FLOW_YEAR).map(year => <button type="button" key={year} className={Number(yearDraft) === year ? 'is-current' : ''} onClick={() => setYearDraft(String(year))}>{year}</button>)}</div>
    </BottomSheet>
    <BottomSheet open={detailOpen && !!selectedPalace} onClose={() => setDetailOpen(false)} title={selectedPalace ? scopeName(selectedPalace) : '宫位详情'} description={selectedPalace ? `${timeView === 'mingpan' ? '本命' : timeView === 'liunian' ? `${selectedYear} 流年` : '当前大限'} · 本命${selectedPalace.name} · ${STEMS[selectedPalace.stem]}${BRANCHES[selectedPalace.branch]}` : undefined} size="large"
      footer={selectedPalace && <Button icon="sparkles" onClick={() => { setDetailOpen(false); onAskPalace(selectedPalace); }}>请 AI 解读本命{selectedPalace.name}</Button>}>
      {selectedPalace && <>
        <Section title="完整星曜"><div style={{ padding:16 }} className="ios-star-list">{selectedPalace.stars.map((star,index) => <div className="ios-star-item" key={`${star.name}-${index}`}><span style={{ fontWeight:star.type === 'major' ? 650 : 400 }}>{star.name}</span>{star.brightnessRaw && <small>{star.brightnessRaw}</small>}{star.siHua && <Mark value={star.siHua}/>}{overlay[star.name] && <Mark value={overlay[star.name]} layer={layer}/>}</div>)}{!selectedPalace.stars.length && <p className="ios-caption">此宫无实坐星曜。</p>}</div></Section>
        {selectedPalace.isEmpty && selectedPalace.borrowedStars?.length ? <InlineMessage>空宫参考对宫{selectedPalace.borrowedFromName}，借星：{selectedPalace.borrowedStars.join('、')}。借星不等于本宫实坐。</InlineMessage> : null}
        <dl className="ios-detail-facts"><div><dt>宫干支</dt><dd>{STEMS[selectedPalace.stem]}{BRANCHES[selectedPalace.branch]}</dd></div><div><dt>大限年龄</dt><dd>{selectedPalace.daXianAge?.join('–') || '—'}</dd></div><div><dt>博士十二神</dt><dd>{shenNames[0]}</dd></div><div><dt>将前 / 岁前</dt><dd>{shenNames[1]} · {shenNames[2]}</dd></div></dl>
        {!!selectedPalace.selfSihua?.length && <p className="ios-caption">宫干自化：{selectedPalace.selfSihua.map(mark => `${mark.starName}化${mark.siHua}`).join('、')}</p>}
        <Section title="三方四正"><div style={{ padding:16 }}><p className="ios-caption">本宫、对宫及两座三合宫已在盘面高亮。</p><div className="ios-related-list">{related.map(branch => <span key={branch}>{chart.palaces.find(palace => palace.branch === branch)?.name} · {BRANCHES[branch]}</span>)}</div></div></Section>
        {timeView !== 'mingpan' && Object.keys(overlay).length > 0 && <Section title={`${layer}四化 · 点击准备问题`} footer="只准备问题，不会自动发送或收费。"><div className="ios-action-list" style={{ padding:10 }}>{Object.entries(overlay).map(([starName, siHua]) => <button type="button" key={starName} onClick={() => { setDetailOpen(false); onAskSiHua({ starName, siHua, view:timeView }); }}><Mark value={siHua} layer={layer}/><span>{starName}化{siHua}</span><Icon name="chevron-right" size={16}/></button>)}</div></Section>}
      </>}
    </BottomSheet>
  </>;
}
