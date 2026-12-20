import { useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { getPref, setPref, type ThemePref } from '@/lib/theme';
import { api } from '@/services/api';

const OPTIONS = [['light', 'Light', Sun], ['dark', 'Dark', Moon], ['system', 'System', Monitor]] as const;

/** Light / Dark / System segmented control; saved on this device and on the account. */
export function AppearanceControl() {
  const [pref, setPrefState] = useState<ThemePref>(getPref());
  const choose = (p: ThemePref) => {
    setPref(p);
    setPrefState(p);
    api.setThemePref(p).catch(() => {});
  };
  return (
    <div role="radiogroup" aria-label="Appearance" className="grid grid-cols-3 gap-1 rounded-xl border border-border bg-surface-2 p-1" data-testid="appearance-control">
      {OPTIONS.map(([key, label, Icon]) => (
        <button key={key} type="button" role="radio" aria-checked={pref === key} data-testid={`color-mode-${key}`} onClick={() => choose(key)}
          className={`flex h-11 items-center justify-center gap-2 rounded-lg text-sm font-semibold transition-colors ${pref === key ? 'bg-primary text-on-primary shadow-sm' : 'text-text hover:bg-surface'}`}>
          <Icon size={16} />{label}
        </button>
      ))}
    </div>
  );
}
