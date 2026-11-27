import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import type { BirthFormState } from '@/components/BirthForm';
import type { BirthInfo } from '@/lib/ziwei/types';
import { PROVINCES } from '@/lib/ziwei/cities';
import { SHICHEN } from '@/lib/ziwei/constants';
import { formToBirthInfo, formToTrueSolarTime } from '@/lib/ziwei/share';
import { BottomSheet, Button, Icon, InlineMessage, Section, Segmented, Switch } from './ui';
import { haptic } from './preferences';

export interface IosBirthFormProps {
  initialData?: Partial<BirthFormState>;
  draftKey?: string | number;
  onDraftChange?: (form: BirthFormState) => void;
  onSubmit: (info: BirthInfo, raw: BirthFormState) => void;
  submitLabel?: string;
}
export function createBirthDraft(initial: Partial<BirthFormState> = {}): BirthFormState {
  return {
    name: initial.name ?? '', year: initial.year ?? '', month: initial.month ?? '', day: initial.day ?? '',
    clockHour: initial.clockHour ?? '8', clockMinute: initial.clockMinute ?? '0', unknownTime: initial.unknownTime ?? false,
    province: initial.province ?? '', city: initial.city ?? '', longitude: initial.longitude ?? 120, gender: initial.gender ?? 'male',
  };
}
export function validateBirthDraft(form: BirthFormState, currentYear = new Date().getFullYear()) {
  const errors: Partial<Record<'name' | 'date' | 'time' | 'location', string>> = {};
  if (form.name.length > 80) errors.name = '称呼请控制在 80 字以内。';
  const digits = (value: string) => /^\d+$/.test(value);
  const year = Number(form.year), month = Number(form.month), day = Number(form.day);
  if (!digits(form.year) || year < 1900 || year > currentYear) errors.date = `请选择 1900–${currentYear} 年的出生日期。`;
  else {
    const date = new Date(year, month - 1, day);
    if (!digits(form.month) || !digits(form.day) || date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
      errors.date = '这个日期不存在，请重新选择公历生日。';
    }
  }
  if (!form.unknownTime && (!digits(form.clockHour) || !digits(form.clockMinute) || Number(form.clockHour) > 23 || Number(form.clockMinute) > 59)) {
    errors.time = '请选择有效时间：小时 0–23，分钟 0–59。';
  }
  if (form.province && (!Number.isFinite(form.longitude) || form.longitude < -180 || form.longitude > 180)) errors.location = '经度应在 −180° 至 180° 之间。';
  return errors;
}
/** Never reimplement true-solar/late-Zi rules here. Raw strings are retained for the library. */
export function submitBirthDraft(form: BirthFormState, currentYear = new Date().getFullYear()) {
  const errors = validateBirthDraft(form, currentYear);
  const error = Object.values(errors)[0];
  if (error) throw new Error(error);
  return { info: formToBirthInfo(form), raw: { ...form } };
}
/** Calendar picker helpers are used only by explicit year/month edits, never raw initialization. */
export function birthPickerDayCount(year: string, month: string): number {
  if (!/^\d+$/.test(year) || !/^\d+$/.test(month)) return 0;
  const y = Number(year), m = Number(month);
  if (y < 1900 || y > 9999 || m < 1 || m > 12) return 0;
  return new Date(y, m, 0).getDate();
}
export function changeBirthPickerMonth(picker: BirthFormState, change: Partial<Pick<BirthFormState, 'year' | 'month'>>): BirthFormState {
  const next = { ...picker, ...change };
  const count = birthPickerDayCount(next.year, next.month);
  if (!count) return next;
  const originalDay = /^\d+$/.test(next.day) ? Number(next.day) : 0;
  const day = Math.min(Math.max(originalDay, 1), count);
  return day === originalDay ? next : { ...next, day: String(day) };
}
const pad = (value: string | number) => String(value).padStart(2, '0');
const branchNames = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
type Sheet = 'date' | 'time' | 'location' | null;

export default function IosBirthForm({ initialData, draftKey, onDraftChange, onSubmit, submitLabel = '生成命盘' }: IosBirthFormProps) {
  const [form, setForm] = useState(() => createBirthDraft(initialData));
  const [sheet, setSheet] = useState<Sheet>(null);
  const [attempted, setAttempted] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [picker, setPicker] = useState(() => createBirthDraft(initialData));
  const [query, setQuery] = useState('');
  const [placeProvince, setPlaceProvince] = useState('');
  const keyRef = useRef(draftKey);
  const initialRef = useRef(initialData); initialRef.current = initialData;
  const callbackRef = useRef(onDraftChange); callbackRef.current = onDraftChange;
  const element = useRef<HTMLFormElement>(null);
  const id = useId();
  const yearNow = new Date().getFullYear();
  // A parent's inline callback/new initialData object must not overwrite an in-progress draft.
  useEffect(() => {
    if (Object.is(keyRef.current, draftKey)) return;
    keyRef.current = draftKey;
    setForm(createBirthDraft(initialRef.current)); setAttempted(false); setSubmitError(''); setSheet(null);
  }, [draftKey]);
  useEffect(() => { callbackRef.current?.({ ...form }); }, [form]);
  const patch = (next: Partial<BirthFormState>) => {
    setForm(previous => Object.entries(next).every(([key, value]) => Object.is(previous[key as keyof BirthFormState], value)) ? previous : { ...previous, ...next });
    setSubmitError('');
  };
  const errors = validateBirthDraft(form, yearNow);
  const dateValid = !errors.date;
  const solar = useMemo(() => formToTrueSolarTime(form), [form.year, form.month, form.day, form.clockHour, form.clockMinute, form.province, form.longitude]);
  const preview = dateValid ? formToBirthInfo(form) : null;
  const correctedDay = preview && `${preview.year}-${preview.month}-${preview.day}` !== `${Number(form.year)}-${Number(form.month)}-${Number(form.day)}`;
  const dateText = form.year && form.month && form.day ? `${form.year}年${Number(form.month)}月${Number(form.day)}日` : '选择公历日期';
  const timeText = form.unknownTime ? '时辰不详' : `${pad(form.clockHour)}:${pad(form.clockMinute)}`;
  const openPicker = (next: Sheet) => {
    haptic('selection');
    setPicker({ ...form, year: form.year || '1990', month: form.month || '1', day: form.day || '1' });
    setQuery(''); setPlaceProvince(form.province); setSheet(next);
  };
  const locationResults = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return [];
    return PROVINCES.flatMap(province => province.cities.filter(city => `${province.name}${city.name}`.toLowerCase().includes(keyword))
      .map(city => ({ ...city, province: province.name })));
  }, [query]);
  const chooseLocation = (province: string, city: string, longitude: number) => {
    patch({ province, city, longitude }); haptic('selection'); setSheet(null);
  };
  const onGenerate = (event: FormEvent) => {
    event.preventDefault(); setAttempted(true); setSubmitError('');
    const first = Object.keys(errors)[0];
    if (first) {
      element.current?.querySelector<HTMLElement>(`[data-error-field="${first}"]`)?.focus();
      haptic('impact'); return;
    }
    try {
      const result = submitBirthDraft(form, yearNow);
      haptic('success'); onSubmit(result.info, result.raw);
    } catch (error) { setSubmitError(error instanceof Error ? error.message : '暂时无法生成，请核对出生信息。'); }
  };
  const fieldError = (field: keyof typeof errors) => attempted && errors[field]
    ? <p className="ios-form-field-error" id={`${id}-${field}-error`} role="alert">{errors[field]}</p> : null;
  const pickerDate = `${picker.year}-${pad(picker.month)}-${pad(picker.day)}`;
  const pickerDateError = validateBirthDraft({ ...picker, unknownTime: true }, yearNow).date;
  const pickerDayCount = birthPickerDayCount(picker.year, picker.month);

  return <form className="ios-form" ref={element} onSubmit={onGenerate} noValidate>
    <div className="ios-form-intro"><span className="ios-form-eyebrow">YOUR BIRTH CHART</span><h2>从你的出生时刻开始</h2><p>一份命盘，留在你的设备里。</p></div>
    <Section title="基本资料" className="ios-form-group" footer="称呼仅用于本机识别命盘，不随命盘发送给 AI。">
      <label className="ios-form-row" htmlFor={`${id}-name`}>
        <span className="ios-form-row-icon"><Icon name="person" size={21} /></span><span className="ios-form-label">称呼</span>
        <input id={`${id}-name`} data-error-field="name" aria-label="称呼（可选）" maxLength={80} placeholder="可选" value={form.name} onChange={event => patch({ name: event.target.value })} autoComplete="off" />
      </label>{fieldError('name')}
      <div className="ios-form-row ios-form-gender"><span className="ios-form-row-icon"><Icon name="person" size={21} /></span><span className="ios-form-label">性别</span>
        <Segmented value={form.gender} onChange={gender => { patch({ gender }); haptic('selection'); }} label="排盘性别" options={[{ value: 'male', label: '男' }, { value: 'female', label: '女' }]} />
      </div>
      <button type="button" className="ios-form-row ios-form-disclosure" data-error-field="date" aria-label={`出生日期，${dateText}`} aria-invalid={attempted && !!errors.date} aria-describedby={attempted && errors.date ? `${id}-date-error` : undefined} onClick={() => openPicker('date')}>
        <span className="ios-form-row-icon"><Icon name="calendar" size={21} /></span><span className="ios-form-label">出生日期</span><span className={`ios-form-value ${dateValid ? '' : 'ios-form-placeholder'}`}>{dateText}</span><Icon name="chevron-right" size={15} />
      </button>{fieldError('date')}
    </Section>
    <Section title="出生时刻" className="ios-form-group" footer={form.unknownTime ? '按原排盘规则暂以子时起盘，不代表真实时刻；请谨慎参考。' : '输入北京时间，地点与日期将用于真太阳时校正。'}>
      <button type="button" className="ios-form-row ios-form-disclosure" data-error-field="time" disabled={form.unknownTime} aria-label={`出生时间，${timeText}`} aria-invalid={attempted && !!errors.time} aria-describedby={attempted && errors.time ? `${id}-time-error` : undefined} onClick={() => openPicker('time')}>
        <span className="ios-form-row-icon"><Icon name="clock" size={21} /></span><span className="ios-form-label">北京时间</span><span className="ios-form-value ios-form-numerals">{timeText}</span><Icon name="chevron-right" size={15} />
      </button>{fieldError('time')}
      <div className="ios-form-row ios-form-switch-row"><span>不清楚出生时间</span><Switch checked={form.unknownTime} onChange={unknownTime => patch({ unknownTime })} label="不清楚出生时间" /></div>
    </Section>
    <Section title="出生地点" className="ios-form-group" footer={form.province ? `经度 ${Number.isFinite(form.longitude) ? form.longitude.toFixed(2) : '—'}° · 地点数据离线可用` : '可选。未选择地点时，不做经度修正。'}>
      <button type="button" className="ios-form-row ios-form-disclosure" data-error-field="location" aria-label="选择出生地点" aria-invalid={attempted && !!errors.location} onClick={() => openPicker('location')}>
        <span className="ios-form-row-icon"><Icon name="location" size={21} /></span><span className="ios-form-label">地点</span><span className={`ios-form-value ${form.province ? '' : 'ios-form-placeholder'}`}>{form.city || form.province || '选择城市'}</span><Icon name="chevron-right" size={15} />
      </button>{fieldError('location')}
    </Section>
    {dateValid && !errors.time && !form.unknownTime && <div className="ios-form-solar-preview" aria-live="polite">
      <span className="ios-form-preview-symbol"><Icon name="clock" size={23} /></span><div><strong>真太阳时 · {branchNames[solar.branch]}时</strong><span>{SHICHEN[solar.branch]?.range} · 校正 {Math.round(solar.totalCorrectionMinutes) > 0 ? '+' : ''}{Math.round(solar.totalCorrectionMinutes)} 分钟</span>
        {correctedDay && <span>晚子时／跨日校正后按 {preview!.year}年{preview!.month}月{preview!.day}日排盘</span>}</div>
    </div>}
    <details className="ios-form-details"><summary>时间校正说明与高级选项<Icon name="chevron-right" size={14} /></summary><div>
      <p>复用原版真太阳时算法，包含出生日期均时差；按校正后的时刻判断时辰。晚子时 23:00–23:59 按次日排盘，早子时不额外换日。</p>
      <label className="ios-form-longitude">出生地经度<input aria-label="出生地经度" type="number" min={-180} max={180} step="0.01" disabled={!form.province} value={Number.isFinite(form.longitude) ? form.longitude : ''} onChange={event => patch({ longitude: event.target.value === '' ? NaN : Number(event.target.value) })} /><span>°E</span></label>
      <p>高级经度仅在已选择地点时生效。时辰不详会保留你的原始输入，不把默认时辰当作已知出生时间。</p>
    </div></details>
    {submitError && <InlineMessage tone="error">{submitError}</InlineMessage>}
    <Button type="submit" variant="primary" icon="arrow-right" className="ios-form-submit">{submitLabel}</Button>
    <p className="ios-form-local-note"><Icon name="shield" size={14} />仅生成命盘，不会自动保存或发起 AI 解读</p>

    <BottomSheet open={sheet === 'date'} onClose={() => setSheet(null)} title="出生日期" description="请选择公历日期" footer={<Button type="button" disabled={!!pickerDateError} onClick={() => { if (pickerDateError) return; patch({ year: picker.year, month: picker.month, day: picker.day }); setSheet(null); }}>完成</Button>}>
      <div className="ios-form-picker-preview">{picker.year} <span>年</span> {Number(picker.month)} <span>月</span> {Number(picker.day)} <span>日</span></div>
      <div className="ios-form-picker-columns">
        <label>年<select aria-label="出生年份" value={String(Number(picker.year))} size={5} onChange={event => setPicker(previous => changeBirthPickerMonth(previous, { year: event.target.value }))}>{Array.from({ length: yearNow - 1899 }, (_, index) => yearNow - index).map(year => <option key={year} value={year}>{year}</option>)}</select></label>
        <label>月<select aria-label="出生月份" value={String(Number(picker.month))} size={5} onChange={event => setPicker(previous => changeBirthPickerMonth(previous, { month: event.target.value }))}>{Array.from({ length: 12 }, (_, index) => index + 1).map(month => <option key={month} value={month}>{month}月</option>)}</select></label>
        <label>日<select aria-label="出生日期中的日" value={String(Number(picker.day))} size={5} onChange={event => setPicker(previous => ({ ...previous, day: event.target.value }))}>{Array.from({ length: pickerDayCount }, (_, index) => index + 1).map(day => <option key={day} value={day}>{day}日</option>)}</select></label>
      </div>
      <label className="ios-form-system-picker">系统日期选择器<input aria-label="系统公历日期选择器" type="date" min="1900-01-01" max={`${yearNow}-12-31`} value={pickerDate} onChange={event => { const [year, month, day] = event.target.value.split('-'); if (year && month && day) setPicker(previous => ({ ...previous, year, month, day })); }} /></label>
      {pickerDateError && <InlineMessage tone="error">{pickerDateError}</InlineMessage>}
    </BottomSheet>
    <BottomSheet open={sheet === 'time'} onClose={() => setSheet(null)} title="出生时间" description="北京时间 · 24 小时制" footer={<Button type="button" onClick={() => { patch({ clockHour: picker.clockHour, clockMinute: picker.clockMinute }); setSheet(null); }}>完成</Button>}>
      <div className="ios-form-picker-preview ios-form-numerals">{pad(picker.clockHour)}<span> : </span>{pad(picker.clockMinute)}</div>
      <div className="ios-form-picker-columns ios-form-time-picker">
        <label>小时<select aria-label="出生小时" size={5} value={String(Number(picker.clockHour))} onChange={event => setPicker(previous => ({ ...previous, clockHour: event.target.value }))}>{Array.from({ length: 24 }, (_, hour) => <option key={hour} value={hour}>{pad(hour)} 时</option>)}</select></label>
        <label>分钟<select aria-label="出生分钟" size={5} value={String(Number(picker.clockMinute))} onChange={event => setPicker(previous => ({ ...previous, clockMinute: event.target.value }))}>{Array.from({ length: 60 }, (_, minute) => <option key={minute} value={minute}>{pad(minute)} 分</option>)}</select></label>
      </div>
    </BottomSheet>
    <BottomSheet open={sheet === 'location'} onClose={() => setSheet(null)} title="出生地点" description="搜索城市或先选择省份 · 全程离线" size="large">
      <label className="ios-form-search"><Icon name="search" size={19} /><input aria-label="搜索出生地点" type="search" placeholder="搜索城市、省份" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <div className="ios-form-location-list">
        <button type="button" className="ios-form-location-option ios-form-clear-location" onClick={() => chooseLocation('', '', 120)}>不使用地点校正<span>保留北京时间口径</span></button>
        {query.trim() ? <>
          <p className="ios-form-list-caption">{locationResults.length ? `找到 ${locationResults.length} 个地点${locationResults.length > 80 ? '，请细化关键词' : ''}` : '未找到地点，试试城市名称'}</p>
          {locationResults.slice(0, 80).map(city => <button type="button" className="ios-form-location-option" key={`${city.province}-${city.name}`} onClick={() => chooseLocation(city.province, city.name, city.longitude)}><span>{city.name}<small>{city.province}</small></span>{form.province === city.province && form.city === city.name && <Icon name="check" size={20} />}</button>)}
        </> : placeProvince && PROVINCES.some(province => province.name === placeProvince) ? <>
          <button type="button" className="ios-form-location-back" onClick={() => setPlaceProvince('')}><Icon name="chevron-left" size={17} />全部省份<span>{placeProvince}</span></button>
          {PROVINCES.find(province => province.name === placeProvince)!.cities.map(city => <button type="button" key={city.name} className="ios-form-location-option" onClick={() => chooseLocation(placeProvince, city.name, city.longitude)}><span>{city.name}</span>{form.province === placeProvince && form.city === city.name && <Icon name="check" size={20} />}</button>)}
        </> : PROVINCES.map(province => <button type="button" className="ios-form-location-option" key={province.name} onClick={() => { setPlaceProvince(province.name); haptic('selection'); }}><span>{province.name}</span><Icon name="chevron-right" size={15} /></button>)}
      </div>
    </BottomSheet>
  </form>;
}
