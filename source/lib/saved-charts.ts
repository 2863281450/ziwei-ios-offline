import type { BirthFormState } from '../components/BirthForm';
import { generateChart, type LunarMonthPolicy } from './ziwei/algorithm';
import { DEFAULT_LEAP_MONTH } from './ziwei/school-config';
import type { BirthInfo, ZiweiChart } from './ziwei/types';

export const SAVED_CHARTS_KEY = 'ziwei-saved-charts-v1';
const MAX_RECORDS = 50;
const MAX_BYTES = 512 * 1024;
export interface StorageLike { getItem(key: string): string | null; setItem(key: string, value: string): void }
export interface SavedChart {
  id: string;
  title: string;
  birthInfo: BirthInfo & { leapMonthPolicy?: LunarMonthPolicy };
  formData?: BirthFormState;
  createdAt: string;
  updatedAt: string;
}
export interface ChartStore { version: 1; activeId: string | null; records: SavedChart[] }
interface SaveInput {
  id?: string;
  title: string;
  birthInfo: BirthInfo & { leapMonthPolicy?: LunarMonthPolicy };
  formData?: BirthFormState;
}

function fail(message = '本机命盘资料格式无效，请检查后重试。'): never { throw new Error(message); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
  return value as Record<string, unknown>;
}
function number(value: unknown, min: number, max: number, whole = true): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || (whole && !Number.isInteger(value)) || value < min || value > max) fail();
  return value;
}
function string(value: unknown, max: number, required = false, trim = true): string {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) fail();
  const normalized = trim ? value.trim() : value;
  if (required && !normalized) fail();
  return normalized;
}
function dateParts(value: Record<string, unknown>) {
  const year = number(value.year, 1, 9999), month = number(value.month, 1, 12), day = number(value.day, 1, 31);
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) fail('出生日期不存在，请检查本机命盘资料。');
  return { year, month, day };
}
function gender(value: unknown): 'male' | 'female' {
  if (value !== 'male' && value !== 'female') fail('性别资料无效，请检查本机命盘资料。');
  return value;
}
function normalizeBirth(value: unknown): SavedChart['birthInfo'] {
  const birth = object(value);
  const result: SavedChart['birthInfo'] = { ...dateParts(birth), hour: number(birth.hour, 0, 11), gender: gender(birth.gender) };
  for (const key of ['name', 'province', 'city'] as const) if (birth[key] !== undefined) result[key] = string(birth[key], 80);
  if (birth.longitude !== undefined) result.longitude = number(birth.longitude, -180, 180, false);
  if (birth.origInput !== undefined) {
    const original = object(birth.origInput);
    result.origInput = { ...dateParts(original), clockHour: number(original.clockHour, 0, 23), clockMinute: number(original.clockMinute, 0, 59) };
  }
  if (birth.leapMonthPolicy !== undefined) {
    if (!['split', 'next-month', 'prev-month', 'origin-month'].includes(birth.leapMonthPolicy as string)) fail('闰月口径无效，请检查本机命盘资料。');
    result.leapMonthPolicy = birth.leapMonthPolicy as LunarMonthPolicy;
  }
  return result;
}
function numericFormString(value: unknown, maxLength: number, min: number, max: number, optional = false): string {
  const raw = string(value, maxLength, false, false);
  if (optional && raw === '') return raw;
  if (!/^\d+$/.test(raw)) fail('原始表单日期或钟点无效。');
  number(Number(raw), min, max);
  return raw;
}
function normalizeForm(value: unknown): BirthFormState {
  const form = object(value);
  if (typeof form.unknownTime !== 'boolean') fail('原始表单时辰状态无效。');
  const year = numericFormString(form.year, 4, 1, 9999);
  const month = numericFormString(form.month, 2, 1, 12);
  const day = numericFormString(form.day, 2, 1, 31);
  dateParts({ year: Number(year), month: Number(month), day: Number(day) });
  return {
    name: string(form.name, 80, false, false), year, month, day,
    clockHour: numericFormString(form.clockHour, 2, 0, 23, form.unknownTime),
    clockMinute: numericFormString(form.clockMinute, 2, 0, 59, form.unknownTime),
    unknownTime: form.unknownTime, province: string(form.province, 80, false, false), city: string(form.city, 80, false, false),
    longitude: number(form.longitude, -180, 180, false), gender: gender(form.gender),
  };
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value)) fail('本机命盘编号无效。');
  return value;
}
function timestamp(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) fail('本机命盘保存时间无效。');
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) fail('本机命盘保存时间无效。');
  return value;
}
function normalizeRecord(value: unknown): SavedChart {
  const record = object(value);
  const createdAt = timestamp(record.createdAt), updatedAt = timestamp(record.updatedAt);
  if (updatedAt < createdAt) fail('本机命盘更新时间早于创建时间。');
  const result: SavedChart = { id: id(record.id), title: string(record.title, 80, true),
    birthInfo: normalizeBirth(record.birthInfo), createdAt, updatedAt };
  if (record.formData !== undefined) result.formData = normalizeForm(record.formData);
  return result;
}
function bytes(value: string) { return new TextEncoder().encode(value).byteLength; }
function normalizeStore(value: unknown): ChartStore {
  const store = object(value);
  if (store.version !== 1) fail('本机命盘库版本不受支持，原资料未被修改。');
  if (!Array.isArray(store.records)) fail();
  if (store.records.length > MAX_RECORDS) fail('本机最多保存 50 张命盘，请先手动删除不需要的记录。');
  const records = store.records.map(normalizeRecord);
  const ids = new Set(records.map(record => record.id));
  if (ids.size !== records.length) fail('本机命盘编号重复，原资料未被修改。');
  const activeId = store.activeId === null ? null : id(store.activeId);
  if (activeId !== null && !ids.has(activeId)) fail('当前命盘编号不存在，原资料未被修改。');
  const normalized: ChartStore = { version: 1, activeId, records };
  if (bytes(JSON.stringify(normalized)) > MAX_BYTES) fail('本机命盘库超过 512 KiB，请先手动清理记录。');
  return normalized;
}

export function emptyChartStore(): ChartStore { return { version: 1, activeId: null, records: [] }; }

export function loadChartStore(storage: StorageLike): ChartStore {
  let raw: string | null;
  try { raw = storage.getItem(SAVED_CHARTS_KEY); }
  catch { fail('无法读取本机命盘，浏览器可能禁止了本机存储；原资料未被修改。'); }
  if (raw === null || raw === '') return emptyChartStore();
  if (typeof raw !== 'string') fail();
  if (bytes(raw) > MAX_BYTES) fail('本机命盘库超过 512 KiB，原资料未被修改。');
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { fail('本机命盘资料已损坏，无法解析；原资料未被修改。'); }
  return normalizeStore(parsed);
}

export function writeChartStore(storage: StorageLike, store: ChartStore): void {
  const normalized = normalizeStore(store);
  try { storage.setItem(SAVED_CHARTS_KEY, JSON.stringify(normalized)); }
  catch { fail('保存本机命盘失败，浏览器可能禁止存储或可用空间不足；请勿关闭当前命盘。'); }
}

let fallbackSequence = 0;
function uniqueId(records: SavedChart[]): string {
  const used = new Set(records.map(record => record.id));
  try {
    const candidate = globalThis.crypto?.randomUUID?.();
    if (candidate && !used.has(candidate) && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(candidate)) return candidate;
  } catch { /* Secure contexts are not required for the fallback. */ }
  for (let attempt = 0; attempt < 32; attempt++) {
    const candidate = `chart-${Date.now().toString(36)}-${(++fallbackSequence).toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    if (!used.has(candidate)) return candidate;
  }
  return fail('无法生成唯一命盘编号，请重试。');
}
function saveTime(now?: Date | string | number): string {
  const value = now === undefined ? new Date() : now instanceof Date ? new Date(now.getTime()) : new Date(now);
  if (!Number.isFinite(value.getTime())) fail('保存时间无效。');
  return timestamp(value.toISOString());
}

export function upsertSavedChart(store: ChartStore, input: SaveInput, now?: Date | string | number): { store: ChartStore; record: SavedChart } {
  const normalized = normalizeStore(store);
  const value = object(input);
  const existingId = value.id === undefined ? undefined : id(value.id);
  const index = existingId === undefined ? -1 : normalized.records.findIndex(record => record.id === existingId);
  if (existingId !== undefined && index < 0) fail('未找到要更新的本机命盘，请重新选择。');
  if (index < 0 && normalized.records.length >= MAX_RECORDS) fail('本机最多保存 50 张命盘，请先手动删除不需要的记录。');
  const time = saveTime(now);
  const previous = index >= 0 ? normalized.records[index] : undefined;
  const record = normalizeRecord({ id: existingId ?? uniqueId(normalized.records), title: value.title,
    birthInfo: value.birthInfo, formData: value.formData, createdAt: previous?.createdAt ?? time, updatedAt: time });
  const records = [...normalized.records];
  if (index < 0) records.unshift(record); else records[index] = record;
  const result = normalizeStore({ version: 1, activeId: record.id, records });
  return { store: result, record: result.records.find(item => item.id === record.id)! };
}

export function selectSavedChart(store: ChartStore, selectedId: string): ChartStore {
  const normalized = normalizeStore(store);
  const selected = id(selectedId);
  if (!normalized.records.some(record => record.id === selected)) fail('未找到要打开的本机命盘。');
  return { ...normalized, activeId: selected };
}

/** Confirmation belongs to the UI. This pure helper never selects another chart implicitly. */
export function removeSavedChart(store: ChartStore, selectedId: string): ChartStore {
  const normalized = normalizeStore(store);
  const selected = id(selectedId);
  if (!normalized.records.some(record => record.id === selected)) fail('未找到要删除的本机命盘。');
  return { ...normalized, activeId: normalized.activeId === selected ? null : normalized.activeId,
    records: normalized.records.filter(record => record.id !== selected) };
}

export function rebuildSavedChart(record: SavedChart): ZiweiChart {
  const normalized = normalizeRecord(record);
  try {
    // birthInfo already contains corrected date/branch. Never run formToBirthInfo on it again.
    return generateChart(normalized.birthInfo, { leapMonth: normalized.birthInfo.leapMonthPolicy ?? DEFAULT_LEAP_MONTH });
  } catch { return fail('无法根据已存出生资料重建命盘，请检查日期、时辰和闰月口径。'); }
}
