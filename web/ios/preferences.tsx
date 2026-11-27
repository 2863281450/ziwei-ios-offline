import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { MotionConfig } from 'framer-motion';

export type Appearance = 'system' | 'light' | 'dark';
export interface Preferences { appearance: Appearance; reduceMotion: boolean; reduceTransparency: boolean; haptics: boolean }
export const PREFERENCES_KEY = 'ziwei-ui-preferences-v1';
export const DEFAULT_PREFERENCES: Preferences = { appearance: 'system', reduceMotion: false, reduceTransparency: false, haptics: true };
interface State {
  preferences: Preferences; theme: 'light' | 'dark'; reducedMotion: boolean; systemReducedMotion: boolean;
  update: <K extends keyof Preferences>(key: K, value: Preferences[K]) => void;
}
const Context = createContext<State>({ preferences: DEFAULT_PREFERENCES, theme: 'light', reducedMotion: false, systemReducedMotion: false, update: () => {} });
let hapticsEnabled = true;
interface NativeUi { appearance?: (value: string) => void; haptic?: (value: string) => void }
function nativeUi(): NativeUi | undefined { return typeof window === 'undefined' ? undefined : (window as unknown as { ZiweiNative?: NativeUi }).ZiweiNative; }
export function haptic(kind: 'selection' | 'impact' | 'success' = 'selection') {
  if (!hapticsEnabled) return;
  try { nativeUi()?.haptic?.(kind); } catch { /* Optional platform feedback must never prevent an action. */ }
}
export function readPreferences(): Preferences {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFERENCES_KEY) || '{}');
    return {
      appearance: ['system', 'light', 'dark'].includes(raw.appearance) ? raw.appearance : 'system',
      reduceMotion: raw.reduceMotion === true, reduceTransparency: raw.reduceTransparency === true,
      haptics: raw.haptics !== false,
    };
  } catch { return { ...DEFAULT_PREFERENCES }; }
}
function matches(query: string) { return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches; }
function apply(preferences: Preferences, dark: boolean, motion: boolean) {
  if (typeof document === 'undefined') return;
  const theme = preferences.appearance === 'system' ? dark ? 'dark' : 'light' : preferences.appearance;
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.reduceMotion = String(preferences.reduceMotion || motion);
  document.documentElement.dataset.reduceTransparency = String(preferences.reduceTransparency);
  document.documentElement.style.colorScheme = theme;
  hapticsEnabled = preferences.haptics;
  try { nativeUi()?.appearance?.(preferences.appearance); } catch { }
}
/** Called before rendering to avoid a black flash and to retain persisted appearance preferences. */
export function initializeAppearance() {
  apply(readPreferences(), matches('(prefers-color-scheme: dark)'), matches('(prefers-reduced-motion: reduce)'));
}
export function IosPreferencesProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState(readPreferences);
  const [dark, setDark] = useState(() => matches('(prefers-color-scheme: dark)'));
  const [systemReducedMotion, setSystemReducedMotion] = useState(() => matches('(prefers-reduced-motion: reduce)'));
  useEffect(() => {
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onScheme = () => setDark(scheme.matches);
    const onMotion = () => setSystemReducedMotion(motion.matches);
    scheme.addEventListener('change', onScheme); motion.addEventListener('change', onMotion);
    return () => { scheme.removeEventListener('change', onScheme); motion.removeEventListener('change', onMotion); };
  }, []);
  useEffect(() => { apply(preferences, dark, systemReducedMotion); }, [preferences, dark, systemReducedMotion]);
  const value = useMemo<State>(() => ({
    preferences, theme: preferences.appearance === 'system' ? dark ? 'dark' : 'light' : preferences.appearance,
    reducedMotion: preferences.reduceMotion || systemReducedMotion, systemReducedMotion,
    update(key, next) {
      setPreferences(previous => {
        const result = { ...previous, [key]: next };
        try { localStorage.setItem(PREFERENCES_KEY, JSON.stringify(result)); } catch { }
        return result;
      });
    },
  }), [preferences, dark, systemReducedMotion]);
  return <Context.Provider value={value}><MotionConfig reducedMotion={value.reducedMotion ? 'always' : 'never'}>{children}</MotionConfig></Context.Provider>;
}
export const useIosPreferences = () => useContext(Context);
