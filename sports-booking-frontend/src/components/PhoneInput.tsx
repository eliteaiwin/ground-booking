import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search, X } from 'lucide-react';
import { COUNTRIES, countryByIso, formatNational, invalidPhoneMessage, isValidNational, normalizePhoneInput, type CountryCode } from '@/lib/phoneNumber';

interface Props {
  id?: string;
  iso: CountryCode;
  national: string;
  onChange: (v: { iso: CountryCode; national: string }) => void;
  allowed?: string[] | null;
  disabled?: boolean;
  autoFocus?: boolean;
  showHint?: boolean;
}

/** Country picker (flag + dial code, searchable) and a digits-only number box that formats as you type. */
export function PhoneInput({ id = 'phone', iso, national, onChange, allowed, disabled, autoFocus, showHint = true }: Props) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const country = countryByIso(iso);
  const valid = isValidNational(national, iso);
  const bad = !!national && !valid && national.length >= 6;
  const list = useMemo(() => {
    const t = q.trim().toLowerCase().replace(/^\+/, '');
    return COUNTRIES.filter(c => (!allowed || allowed.includes(c.iso))
      && (!t || c.name.toLowerCase().includes(t) || c.dial.startsWith(t) || c.iso.toLowerCase() === t));
  }, [q, allowed]);
  useEffect(() => { if (open) setTimeout(() => searchRef.current?.focus(), 0); else setQ(''); }, [open]);

  return (
    <div className="space-y-1.5">
      <div className={`flex h-12 items-stretch overflow-hidden rounded-xl border-[1.5px] bg-white transition-colors focus-within:border-[#12A150] ${bad ? 'border-[#D92D20]' : valid ? 'border-[#12A150]' : 'border-[#DDE3DD]'}`}>
        <button type="button" disabled={disabled} onClick={() => setOpen(true)} data-testid="country-picker"
          aria-label={`Country: ${country?.name || iso} +${country?.dial}`}
          className="flex shrink-0 items-center gap-1.5 border-r border-[#DDE3DD] bg-[#F4F6F3] px-3 text-[15px] font-semibold text-[#2F3B33] active:bg-[#E8EDE8] disabled:opacity-60">
          <span className="text-lg leading-none" aria-hidden>{country?.flag}</span>
          <span>+{country?.dial}</span>
          <ChevronDown size={14} className="text-[#55625A]" />
        </button>
        <input id={id} type="tel" inputMode="numeric" autoComplete="tel-national" disabled={disabled} autoFocus={autoFocus}
          data-testid="phone-input"
          placeholder={iso === 'IN' ? '98765 43210' : 'Mobile number'}
          value={formatNational(national, iso)}
          onChange={e => onChange(normalizePhoneInput(e.target.value, iso))}
          onPaste={e => { e.preventDefault(); onChange(normalizePhoneInput(e.clipboardData.getData('text'), iso)); }}
          className="min-w-0 flex-1 bg-transparent px-3 text-base tracking-wide text-[#0F1A14] outline-none placeholder:text-[#8A958E]"
          aria-invalid={bad} aria-describedby={`${id}-hint`} />
      </div>
      {showHint && (
        <p id={`${id}-hint`} data-testid="phone-hint" className={`text-xs ${bad ? 'text-[#B42318]' : valid ? 'text-[#0E6B35]' : 'text-[#55625A]'}`}>
          {bad ? invalidPhoneMessage(iso) : valid ? 'Looks good' : national ? invalidPhoneMessage(iso) : `Enter your ${country?.name || ''} mobile number`}
        </p>
      )}

      {open && (
        <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 sm:items-center" onClick={() => setOpen(false)}>
          <div role="dialog" aria-label="Choose country" onClick={e => e.stopPropagation()}
            className="flex max-h-[80vh] w-full max-w-md flex-col rounded-t-3xl bg-white shadow-xl sm:rounded-3xl">
            <div className="flex items-center gap-2 border-b border-[#E3E8E3] p-4">
              <div className="relative flex-1">
                <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#55625A]" />
                <input ref={searchRef} value={q} onChange={e => setQ(e.target.value)} placeholder="Search country or code"
                  data-testid="country-search"
                  className="h-11 w-full rounded-xl border border-[#DDE3DD] pl-9 pr-3 text-base outline-none focus:border-[#12A150]" />
              </div>
              <button type="button" aria-label="Close" data-close onClick={() => setOpen(false)}
                className="flex h-11 w-11 items-center justify-center rounded-xl hover:bg-[#F4F6F3]"><X size={18} /></button>
            </div>
            <ul className="flex-1 overflow-y-auto py-1" data-testid="country-list">
              {list.length === 0 && <li className="px-4 py-6 text-center text-sm text-[#55625A]">No country matches "{q}"</li>}
              {list.map(c => (
                <li key={c.iso}>
                  <button type="button" data-testid={`country-${c.iso}`}
                    onClick={() => { onChange(normalizePhoneInput(national, c.iso as CountryCode)); setOpen(false); }}
                    className={`flex min-h-[44px] w-full items-center gap-3 px-4 py-2 text-left text-[15px] hover:bg-[#F4F6F3] active:bg-[#E8EDE8] ${c.iso === iso ? 'bg-[#E3F5EA] font-semibold' : ''}`}>
                    <span className="text-xl leading-none" aria-hidden>{c.flag}</span>
                    <span className="flex-1 truncate">{c.name}</span>
                    <span className="text-[#55625A]">+{c.dial}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
