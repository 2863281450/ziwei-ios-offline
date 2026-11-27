import { BRANCHES, PALACE_NAMES_ORDER, STEMS } from './constants';
import { getLiuNianSiHua, getSiHuaByStem, getYearBranchIndex } from './sihua';
import { jiangQianShenName, suiQianShenName } from './shier-shen';
import { getDaXianIndexForYear } from './yunxian-context';
import type { DaXian, SiHua, ZiweiChart } from './types';

export const MIN_FLOW_YEAR = 1900;
export const MAX_FLOW_YEAR = 2200;
export const ANNUAL_CALENDAR_CONVENTION = '年份数字标识整年流年；年干支及虚岁按该年度标签计算，不推公历某日的春节或立春精确边界。仅提供年度资料，没有流月、流日、流时数据。';

export function getAnnualPalaceName(year: number, branch: number): string {
  if (!Number.isInteger(year) || year < MIN_FLOW_YEAR || year > MAX_FLOW_YEAR
    || !Number.isInteger(branch) || branch < 0 || branch > 11) {
    throw new RangeError('Annual year or palace branch is out of range');
  }
  return PALACE_NAMES_ORDER[(getYearBranchIndex(year) - branch + 12) % 12];
}

/** Minimal, validated local inputs. The birth-year field is never included in the output. */
export interface AnnualChartInput {
  lunarInfo: { lunarYear: number };
  daXians: DaXian[];
  palaces: { branch: number; stem: number; name: string; stars: { name: string }[] }[];
  currentDaXian: { index: number; startAge: number; endAge: number; palaceBranch: number; natalPalaceName: string } | null;
}
export interface AnnualTimeSelection {
  view: 'mingpan' | 'daxian' | 'liunian';
  selectedYear: number;
  currentYear: number;
}

export function buildAnnualContext(chart: AnnualChartInput, selection: AnnualTimeSelection) {
  const sortedPalaces = [...chart.palaces].sort((left, right) => left.branch - right.branch);
  const transformationsAt = (transforms: Record<SiHua, string>, year: number, daXianBranch?: number) =>
    (['禄', '权', '科', '忌'] as SiHua[]).map(transformation => {
      const starName = transforms[transformation];
      const locations = sortedPalaces.filter(palace => palace.stars.some(star => star.name === starName)).map(palace => ({
        branch: palace.branch, branchName: BRANCHES[palace.branch],
        natalPalaceName: palace.name, annualPalaceName: getAnnualPalaceName(year, palace.branch),
        daXianPalaceName: daXianBranch === undefined ? undefined : PALACE_NAMES_ORDER[(daXianBranch - palace.branch + 12) % 12],
      }));
      return { transformation, starName, locations,
        note: locations.length ? null : '本命星曜数据未找到该星，不能编造落宫。' };
    });
  const enrichDaXian = (dx: AnnualChartInput['currentDaXian'], year: number) => {
    if (!dx) return null;
    const palace = sortedPalaces.find(palace => palace.branch === dx.palaceBranch);
    if (!palace) return null;
    return { ...dx, stemIndex: palace.stem, stemName: STEMS[palace.stem],
      siHua: transformationsAt(getSiHuaByStem(palace.stem), year, dx.palaceBranch) };
  };
  const forYear = (year: number) => {
    const { stemIndex, stemName, transforms } = getLiuNianSiHua(year);
    const branch = getYearBranchIndex(year);
    const age = year - chart.lunarInfo.lunarYear + 1;
    // This existing helper only reads these two validated fields; never cast a raw request.
    const lookup = { lunarInfo: chart.lunarInfo, daXians: chart.daXians };
    const daXianIndex = age < 1 ? -1 : getDaXianIndexForYear(lookup as ZiweiChart, year);
    const firstStart = chart.daXians.length ? Math.min(...chart.daXians.map(dx => dx.startAge)) : null;
    const status = age < 1 ? 'before-birth' : daXianIndex >= 0 ? 'active'
      : firstStart !== null && age < firstStart ? 'childhood' : 'outside-range';
    const note = status === 'before-birth' ? '该年度早于出生年度，不提供个人流年或大限解读。'
      : status === 'childhood' ? '该年度处于童限，尚未进入实际大限；不以现实当前大限替代。'
        : status === 'outside-range' ? '该年度超出已生成的实际大限范围；不回退现实当前大限。' : null;
    const dx = daXianIndex >= 0 ? chart.daXians[daXianIndex] : undefined;
    const dxPalace = dx ? sortedPalaces.find(palace => palace.branch === dx.palaceBranch) : undefined;
    const daXian = enrichDaXian(dx && dxPalace ? {
      index: daXianIndex, startAge: dx.startAge, endAge: dx.endAge,
      palaceBranch: dx.palaceBranch, natalPalaceName: dxPalace.name,
    } : null, year);
    const palaces = status === 'before-birth' ? null : sortedPalaces.map(palace => ({
      branch: palace.branch, branchName: BRANCHES[palace.branch],
      natalPalaceName: palace.name, annualPalaceName: getAnnualPalaceName(year, palace.branch),
      suiQianShen: suiQianShenName(branch, palace.branch), jiangQianShen: jiangQianShenName(branch, palace.branch),
    }));
    const siHua = status === 'before-birth' ? null : transformationsAt(transforms, year, dx?.palaceBranch);
    return {
      year, stemIndex, stemName, branchIndex: branch, branchName: BRANCHES[branch],
      ganzhi: `${stemName}${BRANCHES[branch]}`, mingGongBranch: branch,
      nominalAge: age < 1 ? null : age, status, note, palaces, siHua, daXian,
    };
  };
  const currentAnnual = forYear(selection.currentYear);
  const selectedAnnual = selection.selectedYear === selection.currentYear ? currentAnnual : forYear(selection.selectedYear);
  return {
    ...selection, calendarConvention: ANNUAL_CALENDAR_CONVENTION,
    currentAnnual, selectedAnnual,
    effectiveDaXian: selection.view === 'liunian' ? selectedAnnual.daXian : enrichDaXian(chart.currentDaXian, selection.currentYear),
    effectiveDaXianSource: selection.view === 'liunian' ? 'selectedAnnual' : 'currentDaXian',
  };
}
