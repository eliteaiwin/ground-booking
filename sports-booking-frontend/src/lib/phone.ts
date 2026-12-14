// Phone numbers show without a country code when they belong to the "home" country (the ground's country,
// India by default); numbers from other countries show as +<code>-<number> with a non-breaking hyphen.
// Bare 10-digit numbers are Indian.
let homeCode = '91';

export const setPhoneHomeCountry = (code?: string | null) => {
  homeCode = (code || '').replace(/\D/g, '') || '91';
};

export const COUNTRY_CODES: { code: string; name: string }[] = [
  { code: '91', name: 'India' },
  { code: '44', name: 'United Kingdom' },
  { code: '1', name: 'USA / Canada' },
  { code: '971', name: 'UAE' },
  { code: '966', name: 'Saudi Arabia' },
  { code: '974', name: 'Qatar' },
  { code: '65', name: 'Singapore' },
  { code: '61', name: 'Australia' },
  { code: '64', name: 'New Zealand' },
  { code: '49', name: 'Germany' },
  { code: '977', name: 'Nepal' },
  { code: '94', name: 'Sri Lanka' },
];

export const formatPhone = (phone?: string | null): string => {
  const raw = (phone || '').trim();
  if (!raw) return '';
  const digits = raw.replace(/^\+/, '').replace(/[\s-]/g, '');
  let code = '';
  let local = digits;
  if (digits.length === 10) code = '91';
  else if (digits.length > 10) { code = digits.slice(0, digits.length - 10); local = digits.slice(-10); }
  else return raw;
  return code === homeCode ? local : `+${code}\u2011${local}`;
};

// Phone input: only digits, spaces and hyphens, plus one leading + for a country code. Letters are dropped as you type.
export const cleanPhoneInput = (v: string): string => {
  const t = v.replace(/[^\d+\s-]/g, '');
  return (t.trimStart().startsWith('+') ? '+' : '') + t.replace(/\+/g, '').trimStart();
};

const span = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => String(a + i));
// ITU calling codes (prefix-free), same list as the server.
const ALL_CODES = new Set([
  '1', '7', '20', '27', '30', '31', '32', '33', '34', '36', '39', '40', '41', '43', '44', '45', '46', '47', '48', '49',
  '51', '52', '53', '54', '55', '56', '57', '58', '60', '61', '62', '63', '64', '65', '66', '81', '82', '84', '86',
  '90', '91', '92', '93', '94', '95', '98', '211', '212', '213', '216', '218', '290', '291', '297', '298', '299',
  '420', '421', '423', '850', '852', '853', '855', '856', '880', '886',
  ...span(220, 258), ...span(260, 269), ...span(350, 359), ...span(370, 389), ...span(500, 509), ...span(590, 599),
  ...span(670, 692), ...span(960, 968), ...span(970, 977), ...span(992, 998),
]);
const matchCode = (digits: string) => [1, 2, 3].map(n => digits.slice(0, n)).find(c => ALL_CODES.has(c));

// Same rules as the server: India needs 10 digits starting 6-9, other countries 6-12 digits. '' means valid.
export const phoneError = (v: string, countryCode = '91'): string => {
  const s = v.trim();
  if (!s) return '';
  if (!/^\+?[\d\s\-()]+$/.test(s)) return 'Only digits, with + before a country code';
  const intl = s.startsWith('+') || s.startsWith('00');
  let digits = s.replace(/\D/g, '');
  if (s.startsWith('00')) digits = digits.slice(2);
  let cc = countryCode.replace(/\D/g, '') || '91';
  if (!ALL_CODES.has(cc)) return 'Choose a valid country code';
  let national = digits;
  const code = intl ? matchCode(digits) : undefined;
  if (intl && !code) return 'Unknown country code, e.g. +44 for the UK';
  if (code && digits.length - code.length >= 6) { cc = code; national = digits.slice(code.length); }
  else {
    if (!intl && digits.length === 10 + cc.length && digits.startsWith(cc)) national = digits.slice(cc.length);
    if (national.length === 11 && national.startsWith('0')) national = national.slice(1);
  }
  if (cc === '91' && national.length !== 10) return `Enter a 10-digit Indian mobile number (${national.length} digits now)`;
  if (cc === '91' && !/^[6-9]/.test(national)) return 'Indian mobile numbers start with 6, 7, 8 or 9';
  if (national.length < 6 || national.length > 12) return 'Enter a valid mobile number';
  return '';
};
