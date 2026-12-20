import { gameStartMs } from './gameStatus';

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const IST_MS = 330 * 60000;

/** "7:00 PM" from "19:00". */
export const time12 = (hhmm?: string | null) => {
  const [h, m] = (hhmm || '00:00').split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
const addMinutes = (hhmm: string, mins: number) => {
  const [h, m] = (hhmm || '00:00').split(':').map(Number);
  const t = (h * 60 + (m || 0) + mins) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};
/** "Sun, 21 Dec" from "2026-12-21". */
export const shortDate = (ymd: string) => {
  const [y, mo, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return `${WD[dt.getUTCDay()]}, ${d} ${MON[mo - 1]}`;
};
/** "Sun, 21 Dec · 7:00 – 8:30 PM" */
export const gameWhen = (g: { game_date: string; game_time?: string | null; duration_minutes?: number }) => {
  const start = time12(g.game_time);
  if (!g.duration_minutes) return `${shortDate(g.game_date)} · ${start}`;
  const end = time12(addMinutes(g.game_time || '00:00', g.duration_minutes));
  const sameHalf = start.slice(-2) === end.slice(-2);
  return `${shortDate(g.game_date)} · ${sameHalf ? start.slice(0, -3) : start} – ${end}`;
};

/** Today's date in India and the next days, for the week strip. */
export const istDays = (count = 7) => {
  const today = new Date(Date.now() + IST_MS);
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + i));
    const ymd = d.toISOString().slice(0, 10);
    return { ymd, dow: WD[d.getUTCDay()].toUpperCase(), num: d.getUTCDate() };
  });
};

export const istGreeting = () => {
  const h = new Date(Date.now() + IST_MS).getUTCHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};
export const istLongDate = () => new Date(Date.now() + IST_MS)
  .toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

export const gameEndMs = (g: { game_date: string; game_time?: string | null; duration_minutes?: number }) =>
  gameStartMs(g) + (g.duration_minutes || 0) * 60000;

/** "Starts in 26h", "Starts in 3d", "Started". */
export const startsIn = (g: { game_date: string; game_time?: string | null }) => {
  const mins = Math.round((gameStartMs(g) - Date.now()) / 60000);
  if (mins <= 0) return 'Started';
  if (mins < 60) return `Starts in ${mins}m`;
  if (mins < 72 * 60) return `Starts in ${Math.floor(mins / 60)}h`;
  return `Starts in ${Math.floor(mins / 1440)}d`;
};
