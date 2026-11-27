import type { BirthFormState } from '@/components/BirthForm';
import type { BirthInfo, Palace, ZiweiChart } from '@/lib/ziwei/types';
import type { AnalysisTimeContext } from '@/lib/ai-time-client';
export type AppTab = 'chart' | 'library' | 'insight' | 'settings';
export type TimeView = AnalysisTimeContext['view'];
export interface SelectedSiHua { starName: string; siHua: string; view: TimeView }
export interface IosBirthFormProps {
  initialData?: Partial<BirthFormState>; draftKey?: string | number;
  onDraftChange?: (form: BirthFormState) => void;
  onSubmit: (info: BirthInfo, raw: BirthFormState) => void; submitLabel?: string;
}
export interface IosChartProps {
  chart: ZiweiChart; timeView: TimeView; selectedYear: number; currentYear: number;
  onViewChange: (view: TimeView) => void; onYearChange: (year: number) => void;
  onAskPalace: (palace: Palace) => void;
  onAskSiHua: (selection: SelectedSiHua) => void;
}
