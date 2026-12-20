// Light / Dark / System theme. The theme is data-theme on <html>; colours come from src/styles/tokens.css.
import { Capacitor } from '@capacitor/core';
import { StatusBar, Style } from '@capacitor/status-bar';

export type ThemePref = 'light' | 'dark' | 'system';
export type Theme = 'light' | 'dark';
const KEY = 'theme';
const OLD_KEY = 'color_mode';
const mq = () => window.matchMedia('(prefers-color-scheme: dark)');

export function getPref(): ThemePref {
  const v = localStorage.getItem(KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}

export function resolve(pref: ThemePref = getPref()): Theme {
  return pref === 'system' ? (mq().matches ? 'dark' : 'light') : pref;
}

const toHex = (rgb: string) => {
  const n = rgb.match(/\d+/g);
  return n && n.length >= 3 ? '#' + n.slice(0, 3).map(x => Number(x).toString(16).padStart(2, '0')).join('') : '';
};

function syncNative(t: Theme, bg: string) {
  if (!Capacitor.isNativePlatform()) return;
  StatusBar.setStyle({ style: t === 'dark' ? Style.Dark : Style.Light }).catch(() => {});
  if (Capacitor.getPlatform() === 'android' && bg) StatusBar.setBackgroundColor({ color: toHex(bg) }).catch(() => {});
}

export function apply(pref: ThemePref = getPref()): Theme {
  const t = resolve(pref), el = document.documentElement;
  el.dataset.theme = t;
  el.classList.toggle('dark', t === 'dark');
  el.style.colorScheme = t;
  const bg = getComputedStyle(el).getPropertyValue('--c-bg').trim();
  if (bg) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', toHex(bg) || bg);
  syncNative(t, bg);
  window.dispatchEvent(new CustomEvent('themechange', { detail: t }));
  return t;
}

export function setPref(pref: ThemePref): Theme {
  localStorage.setItem(KEY, pref);
  return apply(pref);
}

export function initTheme() {
  const old = localStorage.getItem(OLD_KEY);
  if (old && !localStorage.getItem(KEY) && (old === 'light' || old === 'dark' || old === 'system')) localStorage.setItem(KEY, old);
  localStorage.removeItem(OLD_KEY);
  apply();
  mq().addEventListener('change', () => { if (getPref() === 'system') apply('system'); });
  window.addEventListener('storage', e => { if (e.key === KEY) apply(); });
}
