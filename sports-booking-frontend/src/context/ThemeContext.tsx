import { createContext, useContext, useState, useEffect, ReactNode, useMemo } from 'react';
import { api } from '../services/api';

interface RoleTheme {
  primary_color: string;
  header_bg: string;
  button_bg: string;
  button_hover: string;
  accent_color: string;
}

type RoleThemes = Record<string, RoleTheme>;

interface ThemeContextType {
  themes: RoleThemes;
  activeTheme: RoleTheme;
  refreshThemes: () => Promise<void>;
}

const DEFAULT_THEMES: RoleThemes = {};

const UNIFIED_THEME: RoleTheme = { primary_color: 'var(--c-primary)', header_bg: 'var(--c-hero)', button_bg: 'var(--c-primary)', button_hover: 'var(--c-primary-hover)', accent_color: 'var(--c-primary)' };

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export function ThemeProvider({ children, activeRole }: { children: ReactNode; activeRole: string }) {
  const [themes, setThemes] = useState<RoleThemes>(DEFAULT_THEMES);

  const loadThemes = async () => {
    try {
      const data = await api.getRoleThemes();
      setThemes({ ...DEFAULT_THEMES, ...data });
    } catch {
      // Use defaults on failure
    }
  };

  useEffect(() => {
    loadThemes();
  }, []);

  // Ver 1.8: one turf-green design for every role; the role shows as a badge instead of a colour.
  const activeTheme = useMemo(() => UNIFIED_THEME, []);
  void activeRole;

  // Apply CSS custom properties whenever activeTheme changes
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--theme-primary', activeTheme.primary_color);
    root.style.setProperty('--theme-header-bg', activeTheme.header_bg);
    root.style.setProperty('--theme-button-bg', activeTheme.button_bg);
    root.style.setProperty('--theme-button-hover', activeTheme.button_hover);
    root.style.setProperty('--theme-accent', activeTheme.accent_color);
  }, [activeTheme]);

  return (
    <ThemeContext.Provider value={{ themes, activeTheme, refreshThemes: loadThemes }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used within ThemeProvider');
  return context;
}
