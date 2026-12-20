// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apply, getPref, initTheme, setPref } from './theme';

let osDark = false;
let onChange: (() => void) | undefined;
beforeEach(() => {
  localStorage.clear();
  osDark = false;
  onChange = undefined;
  window.matchMedia = vi.fn(() => ({
    get matches() { return osDark; },
    addEventListener: (_: string, fn: () => void) => { onChange = fn; },
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
const theme = () => document.documentElement.dataset.theme;

describe('theme', () => {
  it('System follows the OS when it changes', () => {
    initTheme();
    expect(theme()).toBe('light');
    osDark = true;
    onChange?.();
    expect(theme()).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('forced Light and Dark ignore OS changes', () => {
    initTheme();
    setPref('light');
    osDark = true;
    onChange?.();
    expect(theme()).toBe('light');
    setPref('dark');
    osDark = false;
    onChange?.();
    expect(theme()).toBe('dark');
  });

  it('an invalid saved value falls back to System', () => {
    localStorage.setItem('theme', 'purple');
    expect(getPref()).toBe('system');
    osDark = true;
    expect(apply()).toBe('dark');
  });

  it('keeps the choice from the old color_mode setting', () => {
    localStorage.setItem('color_mode', 'dark');
    initTheme();
    expect(getPref()).toBe('dark');
    expect(localStorage.getItem('color_mode')).toBeNull();
  });
});
