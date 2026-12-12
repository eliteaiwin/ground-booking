// Light / Dark / Same as device, saved on this device. Dark mode is the `dark` class on <html>.
export type ColorMode = 'light' | 'dark' | 'system';
const KEY = 'color_mode';
const media = window.matchMedia('(prefers-color-scheme: dark)');

export const getColorMode = (): ColorMode => {
  const v = localStorage.getItem(KEY);
  return v === 'dark' || v === 'system' ? v : 'light';
};

function apply() {
  const mode = getColorMode();
  const dark = mode === 'dark' || (mode === 'system' && media.matches);
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
}

export function setColorMode(mode: ColorMode) {
  localStorage.setItem(KEY, mode);
  apply();
}

export function initColorMode() {
  apply();
  media.addEventListener('change', apply);
}
