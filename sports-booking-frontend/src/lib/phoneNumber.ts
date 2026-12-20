import { AsYouType, getCountries, getCountryCallingCode, isValidPhoneNumber, parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js/max';

export type { CountryCode };
export interface Country { iso: CountryCode; name: string; dial: string; flag: string }

const regionNames = typeof Intl !== 'undefined' && 'DisplayNames' in Intl
  ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;

export const flagOf = (iso: string) =>
  iso.toUpperCase().replace(/./g, c => String.fromCodePoint(127397 + c.charCodeAt(0)));

export const COUNTRIES: Country[] = getCountries()
  .map(iso => ({ iso, name: regionNames?.of(iso) || iso, dial: getCountryCallingCode(iso), flag: flagOf(iso) }))
  .sort((a, b) => a.name.localeCompare(b.name));

export const DEFAULT_COUNTRY: CountryCode = 'IN';
// The main country for a shared calling code (+1 is the USA, +44 the UK, +7 Russia).
const MAIN_FOR_DIAL: Record<string, CountryCode> = { '1': 'US', '7': 'RU', '44': 'GB', '61': 'AU', '39': 'IT', '47': 'NO', '590': 'GP', '262': 'RE', '212': 'MA', '599': 'CW', '358': 'FI', '290': 'SH' };

export const countryByIso = (iso?: string | null) => COUNTRIES.find(c => c.iso === iso);
export const countryName = (iso: CountryCode) => countryByIso(iso)?.name || iso;
export const isoForDial = (dial?: string | null): CountryCode => {
  const d = (dial || '').replace(/\D/g, '');
  return MAIN_FOR_DIAL[d] || COUNTRIES.find(c => c.dial === d)?.iso || DEFAULT_COUNTRY;
};

// Countries whose national numbers really start with 0, so a leading 0 is not a trunk prefix.
const KEEPS_ZERO = new Set(['IT', 'SM', 'VA', 'CI']);
export const MAX_DIGITS = 15;

// Strict: the digits must be exactly the national number (libphonenumber also accepts a trunk 0 or the country code).
export const isValidNational = (national: string, iso: CountryCode) => {
  if (!national || !/^\d+$/.test(national) || !isValidPhoneNumber(national, iso)) return false;
  const p = parsePhoneNumberFromString(national, iso);
  return !!p && p.nationalNumber === national && p.countryCallingCode === getCountryCallingCode(iso);
};

/**
 * Cleans whatever was typed or pasted into the number box: keeps digits only and drops a pasted
 * country code (+91, 0091, 91…) and a leading trunk 0. A full international number for another
 * country (e.g. +44 7911…) switches the country.
 */
export function normalizePhoneInput(raw: string, iso: CountryCode): { iso: CountryCode; national: string } {
  const s = (raw || '').trim();
  let digits = s.replace(/\D/g, '');
  const intl = s.startsWith('+') || digits.startsWith('00');
  if (digits.startsWith('00')) digits = digits.slice(2);
  const dial = getCountryCallingCode(iso);
  if (intl && digits) {
    if (digits.startsWith(dial)) return { iso, national: stripTrunk(digits.slice(dial.length), iso) };
    const parsed = parsePhoneNumberFromString('+' + digits);
    if (parsed?.country && parsed.isValid()) return { iso: countryOf(parsed)!, national: parsed.nationalNumber };
    return { iso, national: stripTrunk(digits, iso).slice(0, MAX_DIGITS) };
  }
  digits = stripTrunk(digits, iso);
  if (!isValidNational(digits, iso) && digits.startsWith(dial)) {
    const rest = stripTrunk(digits.slice(dial.length), iso);
    if (isValidNational(rest, iso)) digits = rest;
  }
  return { iso, national: digits.slice(0, MAX_DIGITS) };
}

// +44 7911… is valid in both Guernsey and the UK: prefer the main country for the calling code.
const countryOf = (p: { country?: CountryCode; countryCallingCode: string; nationalNumber: string }): CountryCode | undefined => {
  const main = MAIN_FOR_DIAL[p.countryCallingCode];
  return main && isValidNational(p.nationalNumber, main) ? main : p.country;
};

const stripTrunk = (digits: string, iso: CountryCode) =>
  KEEPS_ZERO.has(iso) ? digits : digits.replace(/^0+/, '');

/** National number formatted for the box, e.g. "98765 43210". */
export const formatNational = (national: string, iso: CountryCode) =>
  national ? new AsYouType(iso).input(national) : '';

/** +<code><number>, or '' when the number isn't valid for the country. */
export const toE164 = (national: string, iso: CountryCode): string => {
  return isValidNational(national, iso) ? `+${getCountryCallingCode(iso)}${national}` : '';
};

export const invalidPhoneMessage = (iso: CountryCode) => `Enter a valid mobile number for ${countryName(iso)}`;

/** Splits a saved number (E.164, +code, or the national number with a separate dial code) into country + national. */
export function parseSavedPhone(phone?: string | null, dial?: string | null, fallback: CountryCode = DEFAULT_COUNTRY): { iso: CountryCode; national: string } {
  const s = (phone || '').trim();
  if (!s) return { iso: dial ? isoForDial(dial) : fallback, national: '' };
  if (s.includes('@')) return { iso: fallback, national: '' };
  if (s.startsWith('+') || s.startsWith('00')) {
    const p = parsePhoneNumberFromString('+' + s.replace(/\D/g, '').replace(/^00/, ''));
    if (p?.country) return { iso: countryOf(p)!, national: p.nationalNumber };
  }
  if (dial) {
    const p = parsePhoneNumberFromString('+' + dial.replace(/\D/g, '') + s.replace(/\D/g, ''));
    if (p?.country) return { iso: countryOf(p)!, national: p.nationalNumber };
    return { iso: isoForDial(dial), national: s.replace(/\D/g, '') };
  }
  return normalizePhoneInput(s, fallback);
}

const LAST_COUNTRY = 'last_phone_country';
export const lastCountry = (): CountryCode => {
  const iso = localStorage.getItem(LAST_COUNTRY);
  return iso && countryByIso(iso) ? iso as CountryCode : DEFAULT_COUNTRY;
};
export const rememberCountry = (iso: CountryCode) => localStorage.setItem(LAST_COUNTRY, iso);
