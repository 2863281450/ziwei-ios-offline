/** Shared browser/server generation limits. Validation never coerces strings or decimals. */
export const DEFAULT_MAX_TOKENS = 4096;
export const MIN_MAX_TOKENS = 256;
export const MAX_MAX_TOKENS = 16384;
export const TOKEN_LIMIT_OPTIONS = [1600, 4096, 8192, 16384] as const;

export function isValidMaxTokens(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
    && value >= MIN_MAX_TOKENS && value <= MAX_MAX_TOKENS;
}
