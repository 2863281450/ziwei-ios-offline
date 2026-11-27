export interface AnalysisTimeContext {
  view: 'mingpan' | 'daxian' | 'liunian';
  selectedYear: number;
  currentYear: number;
}
export function timeContextKey(context: AnalysisTimeContext): string {
  return `${context.view}:${context.selectedYear}:${context.currentYear}`;
}
export function timeContextLabel(context: AnalysisTimeContext): string {
  const view = context.view === 'liunian' ? `${context.selectedYear} 流年` : context.view === 'daxian' ? '当前大限' : '本命';
  return `${view} · 今年 ${context.currentYear}`;
}
/** Keep original templates and typed questions untouched; time metadata travels separately. */
export function timeAwareQuestion(question: string, _context: AnalysisTimeContext): string {
  return question;
}

/** Invalidating a scope rejects late chunks/errors even if a transport ignores abort. */
export function createTimeRequestGuard() {
  let revision = 0;
  let scope = '';
  return {
    changeScope(next: string) { if (next !== scope) { scope = next; revision++; } },
    invalidate() { revision++; },
    begin(next: string) {
      scope = next;
      const captured = ++revision;
      return () => captured === revision && next === scope;
    },
  };
}
