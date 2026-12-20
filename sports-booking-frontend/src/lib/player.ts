import { formatPhone } from '@/lib/phone';
export interface Player {
  display_name?: string;
  is_guest?: boolean;
  guest_of?: number | null;
  guest_label?: string;
  must_prepay?: boolean;
  always_prepay?: boolean;
  id: number;
  user_id: number;
  name: string;
  phone: string;
  status: string;
  position: string;
  team_id: number | null;
  payment_confirmed: number;
  played: boolean;
  nominated_by: number | null;
  nominated_by_info: string | null;
  nominated_by_name?: string;
  gender?: string;
  joined_at: string;
  photo: string;
  tentative?: boolean;
  tentative_nudged_at?: string | null;
}

function getDisplayMode(): string {
  if (typeof window === 'undefined') return 'first_phone_masked';
  return localStorage.getItem('player_name_display') || 'first_phone_masked';
}

function getFirstName(name: string): string {
  return (name || '').split(' ')[0];
}

function getLastInitial(name: string): string {
  const parts = (name || '').split(' ').filter(Boolean);
  if (parts.length > 1 && parts[1]) return parts[1][0];
  return '';
}

function maskPhone(phone?: string): string {
  if (!phone || phone.length < 4) return phone || '';
  return phone[0] + 'x'.repeat(phone.length - 3) + phone.slice(-2);
}

function phoneText(phone: string, masked: boolean): string {
  const f = formatPhone(phone);
  const i = f.indexOf('\u2011');
  if (!f.startsWith('+') || i < 0) return masked ? maskPhone(f) : f;
  const local = f.slice(i + 1);
  return `${f.slice(0, i)}\u2011${masked ? maskPhone(local) : local}`;
}

export const maskedPhoneText = (phone?: string) => (phone ? phoneText(phone, true) : '');

export const formatPlayerDisplay = (name: string, phone: string, mode?: string, displayName?: string | null) => {
  const custom = (displayName || '').trim();
  if ((phone || '').startsWith('guest-')) return custom || (name || '').trim();
  const displayMode = mode || getDisplayMode();
  const first = custom || getFirstName(name);
  const lastInitial = custom ? '' : getLastInitial(name);
  switch (displayMode) {
    case 'first':
      return first;
    case 'first_last_initial':
      return lastInitial ? `${first} ${lastInitial}.` : first;
    case 'first_phone_masked':
      return phone ? `${first} - ${phoneText(phone, true)}` : first;
    case 'first_phone_visible':
      return phone ? `${first} - ${phoneText(phone, false)}` : first;
    case 'first_last':
      return custom || (name || '').trim() || first;
    case 'first_last_initial_phone_visible': {
      const base = lastInitial ? `${first} ${lastInitial}.` : first;
      return phone ? `${base} - ${phoneText(phone, false)}` : base;
    }
    default:
      return phone ? `${first} - ${phoneText(phone, true)}` : first;
  }
};

/** Names for text shared outside the app (WhatsApp): display names only, no phone numbers (G4).
 * Two people with the same name get their last initial, then their full name, so no label is ambiguous. */
export function shareNames(players: Player[]): Map<number, string> {
  const base = (p: Player) => {
    const custom = (p.display_name || '').trim();
    if (p.is_guest || (p.phone || '').startsWith('guest-')) return custom || p.name.trim();
    return custom || getFirstName(p.name);
  };
  const out = new Map<number, string>();
  const groups = new Map<string, Player[]>();
  players.forEach(p => { const k = base(p).toLowerCase(); groups.set(k, [...(groups.get(k) || []), p]); });
  groups.forEach(list => {
    list.forEach(p => {
      if (list.length === 1 || p.is_guest || (p.display_name || '').trim()) { out.set(p.user_id, base(p)); return; }
      const initial = getLastInitial(p.name);
      const withInitial = initial ? `${base(p)} ${initial}.` : base(p);
      const clash = list.filter(o => o !== p && `${getFirstName(o.name)} ${getLastInitial(o.name)}.` === withInitial).length > 0;
      out.set(p.user_id, clash || !initial ? (p.name || '').trim() : withInitial);
    });
  });
  return out;
}
