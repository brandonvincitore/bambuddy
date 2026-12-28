import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, type AppSettings } from '../api/client';
import { useAuth } from './AuthContext';

type ThemeMode = 'light' | 'dark' | 'system';
type ThemeStyle = 'classic' | 'glow' | 'vibrant';
type DarkBackground = 'graphite' | 'neutral' | 'warm' | 'cool' | 'oled' | 'slate' | 'forest';
type LightBackground = 'neutral' | 'warm' | 'cool';
type ThemeAccent = 'green' | 'teal' | 'blue' | 'orange' | 'purple' | 'red';

interface ThemeContextType {
  mode: ThemeMode;
  resolvedMode: 'light' | 'dark';
  // Dark mode settings
  darkStyle: ThemeStyle;
  darkBackground: DarkBackground;
  darkAccent: ThemeAccent;
  // Light mode settings
  lightStyle: ThemeStyle;
  lightBackground: LightBackground;
  lightAccent: ThemeAccent;
  // Show live print progress (% + accent-coloured ring favicon) in the browser tab
  progressInTitle: boolean;
  setProgressInTitle: (v: boolean) => void;
  tabDisplay: 'percentage' | 'time';
  setTabDisplay: (v: 'percentage' | 'time') => void;
  // Actions
  toggleMode: () => void;
  setMode: (mode: ThemeMode) => void;
  setDarkStyle: (style: ThemeStyle) => void;
  setDarkBackground: (background: DarkBackground) => void;
  setDarkAccent: (accent: ThemeAccent) => void;
  setLightStyle: (style: ThemeStyle) => void;
  setLightBackground: (background: LightBackground) => void;
  setLightAccent: (accent: ThemeAccent) => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

type ThemeSettingKey = `${'dark' | 'light'}_${'style' | 'background' | 'accent'}`;

function readThemeSetting<K extends ThemeSettingKey>(key: K, fallback: AppSettings[K]): AppSettings[K] {
  return (localStorage.getItem(key.replace('_', '-')) as AppSettings[K] | null) || fallback;
}

function storeThemeSetting<K extends ThemeSettingKey>(
  key: K,
  value: AppSettings[K],
  setValue: (value: AppSettings[K]) => void,
) {
  setValue(value);
  localStorage.setItem(key.replace('_', '-'), value);
}

function editThemeSetting<K extends ThemeSettingKey>(key: K, setValue: (value: AppSettings[K]) => void) {
  return (value: AppSettings[K]) => {
    storeThemeSetting(key, value, setValue);
    api.updateSettings({ [key]: value }).catch(() => {});
  };
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  // Auth-aware: read state from AuthContext so the initial getSettings()
  // sync waits until we know whether (a) auth is enabled and (b) there
  // is a logged-in user. Without this the fetch fires on the login page
  // and returns 401 — harmless (the catch swallows it) but noisy in the
  // network panel and wasteful. ThemeProvider is mounted inside
  // AuthProvider in App.tsx specifically so this hook is callable.
  const { authEnabled, user, loading: authLoading, hasPermission } = useAuth();
  const readsAllSettings = hasPermission('settings:read');

  const [mode, setModeState] = useState<ThemeMode>(() => {
    const stored = localStorage.getItem('theme-mode') as ThemeMode | null;
    const legacy = localStorage.getItem('theme') as ThemeMode | null;
    return stored || legacy || 'dark';
  });

  const [systemPreference, setSystemPreference] = useState<'light' | 'dark'>(() => {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });

  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => {
      setSystemPreference(e.matches ? 'dark' : 'light');
    };
    mediaQuery.addEventListener('change', handler);
    return () => mediaQuery.removeEventListener('change', handler);
  }, []);

  const resolvedMode: 'light' | 'dark' = mode === 'system' ? systemPreference : mode;

  const [darkStyle, setDarkStyleState] = useState(() => readThemeSetting('dark_style', 'vibrant'));
  const [darkBackground, setDarkBackgroundState] = useState(() => readThemeSetting('dark_background', 'graphite'));
  const [darkAccent, setDarkAccentState] = useState(() => readThemeSetting('dark_accent', 'green'));
  const [lightStyle, setLightStyleState] = useState(() => readThemeSetting('light_style', 'classic'));
  const [lightBackground, setLightBackgroundState] = useState(() => readThemeSetting('light_background', 'neutral'));
  const [lightAccent, setLightAccentState] = useState(() => readThemeSetting('light_accent', 'green'));

  const [progressInTitle, setProgressInTitleState] = useState<boolean>(() => {
    return localStorage.getItem('progress-in-title') === 'true';
  });
  const setProgressInTitle = (v: boolean) => {
    setProgressInTitleState(v);
    localStorage.setItem('progress-in-title', String(v));
  };

  const [tabDisplay, setTabDisplayState] = useState<'percentage' | 'time'>(() =>
    localStorage.getItem('tab-display') === 'time' ? 'time' : 'percentage'
  );
  const setTabDisplay = (v: 'percentage' | 'time') => {
    setTabDisplayState(v);
    localStorage.setItem('tab-display', v);
  };

  useEffect(() => {
    if (authLoading) return;
    if (authEnabled && user === null) return;
    // The theme is part of what any signed-in user may read (useUiSettings).
    (readsAllSettings ? api.getSettings() : api.getUiSettings()).then((settings) => {
      if (settings.dark_style) storeThemeSetting('dark_style', settings.dark_style, setDarkStyleState);
      if (settings.dark_background) storeThemeSetting('dark_background', settings.dark_background, setDarkBackgroundState);
      if (settings.dark_accent) storeThemeSetting('dark_accent', settings.dark_accent, setDarkAccentState);
      if (settings.light_style) storeThemeSetting('light_style', settings.light_style, setLightStyleState);
      if (settings.light_background) storeThemeSetting('light_background', settings.light_background, setLightBackgroundState);
      if (settings.light_accent) storeThemeSetting('light_accent', settings.light_accent, setLightAccentState);
    }).catch(() => {});
  }, [authLoading, authEnabled, user, readsAllSettings]);

  useEffect(() => {
    const root = document.documentElement;

    root.classList.remove(
      'dark',
      'style-classic', 'style-glow', 'style-vibrant',
      'bg-graphite', 'bg-neutral', 'bg-warm', 'bg-cool', 'bg-oled', 'bg-slate', 'bg-forest',
      'accent-green', 'accent-teal', 'accent-blue', 'accent-orange', 'accent-purple', 'accent-red'
    );

    if (resolvedMode === 'dark') {
      root.classList.add('dark');
      root.classList.add(`style-${darkStyle}`);
      root.classList.add(`bg-${darkBackground}`);
      root.classList.add(`accent-${darkAccent}`);
    } else {
      root.classList.add(`style-${lightStyle}`);
      root.classList.add(`bg-${lightBackground}`);
      root.classList.add(`accent-${lightAccent}`);
    }

    localStorage.setItem('theme-mode', mode);
    localStorage.removeItem('theme');
  }, [mode, resolvedMode, darkStyle, darkBackground, darkAccent, lightStyle, lightBackground, lightAccent]);

  const toggleMode = () => setModeState(prev => {
    if (prev === 'dark') return 'light';
    if (prev === 'light') return 'system';
    return 'dark';
  });

  return (
    <ThemeContext.Provider value={{
      mode,
      resolvedMode,
      darkStyle, darkBackground, darkAccent,
      lightStyle, lightBackground, lightAccent,
      progressInTitle, setProgressInTitle, tabDisplay, setTabDisplay,
      toggleMode, setMode: setModeState,
      setDarkStyle: editThemeSetting('dark_style', setDarkStyleState),
      setDarkBackground: editThemeSetting('dark_background', setDarkBackgroundState),
      setDarkAccent: editThemeSetting('dark_accent', setDarkAccentState),
      setLightStyle: editThemeSetting('light_style', setLightStyleState),
      setLightBackground: editThemeSetting('light_background', setLightBackgroundState),
      setLightAccent: editThemeSetting('light_accent', setLightAccentState),
    }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used within ThemeProvider');
  return context;
}

export type { ThemeMode, ThemeStyle, DarkBackground, LightBackground, ThemeAccent };
