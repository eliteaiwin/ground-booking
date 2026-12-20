import type { ReactNode } from 'react';
import { Trophy } from 'lucide-react';
import { gameStartMs, statusColor, statusLabel, TimeToGame } from '@/lib/gameStatus';
import { gameWhen } from '@/lib/gameCard';
import { formatMoney } from '@/lib/currency';

export interface CardGame {
  id: number;
  title: string;
  sport_type: string;
  ground_name: string;
  game_date: string;
  game_time: string;
  max_players: number;
  cost_per_person: number;
  per_person_amount?: number;
  currency?: string;
  payment_timing: string;
  status: string;
  is_archived: boolean;
  created_by?: number;
  duration_minutes: number;
  selected_players: { user_id: number; name: string; tentative?: number | boolean }[];
  waiting_list: { user_id: number; name: string }[];
  player_of_the_day: { name: string; votes: number } | null;
  payment_summary: { total: number; paid: number; pending: number };
}

type Tone = 'open' | 'wait' | 'full' | 'other';
export type MyStatus = 'Playing' | 'Tentative' | 'Waitlist' | null;

export const myStatus = (g: CardGame, userId?: number): MyStatus => {
  const sel = g.selected_players.find(p => p.user_id === userId);
  if (sel) return sel.tentative ? 'Tentative' : 'Playing';
  return g.waiting_list.some(p => p.user_id === userId) ? 'Waitlist' : null;
};

/** Badge, spots text and the one action for a game card. */
export function cardState(g: CardGame, userId?: number) {
  const n = g.selected_players.length;
  const w = g.waiting_list.length;
  const max = g.max_players || 0;
  const full = max > 0 && n >= max;
  const upcoming = gameStartMs(g) > Date.now();
  const joinable = g.status === 'voting_open' && upcoming;
  const mine = myStatus(g, userId);
  const spots = `${n} of ${max} spots${w ? ` · ${w} on waitlist` : ''}`;
  let badge: string; let tone: Tone; let cta: string; let action: 'join' | 'view' | 'none';
  if (mine) { badge = mine; tone = mine === 'Waitlist' ? 'wait' : 'open'; cta = 'View game'; action = 'view'; }
  else if (joinable && !full) { badge = 'Open'; tone = 'open'; cta = 'Join game'; action = 'join'; }
  else if (joinable) { badge = 'Waitlist'; tone = 'wait'; cta = 'Join waitlist'; action = 'join'; }
  else if (upcoming && full && g.status !== 'cancelled' && g.status !== 'draft') { badge = 'Full'; tone = 'full'; cta = 'Full'; action = 'none'; }
  else { badge = statusLabel(g.status); tone = 'other'; cta = g.status === 'draft' ? 'View draft' : 'View game'; action = 'view'; }
  return { badge, tone, cta, action, spots, pct: max ? Math.min(100, (n / max) * 100) : 0 };
}

const BADGE: Record<Tone, string> = {
  open: 'bg-success-soft text-primary', wait: 'bg-warning-soft text-warning', full: 'bg-surface-2 text-muted', other: '',
};
const BAR: Record<Tone, string> = { open: 'bg-primary', wait: 'bg-warning', full: 'bg-muted', other: 'bg-primary' };
const CTA: Record<Tone, string> = {
  open: 'border-primary bg-primary text-on-primary hover:bg-primary/90',
  wait: 'border-warning/40 bg-surface text-warning hover:bg-warning-soft',
  full: 'border-border bg-surface-2 text-muted',
  other: 'border-border bg-surface text-text hover:bg-bg',
};

export const BallIcon = ({ size = 24 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="10" /><path d="m12 7 4 3-1.5 5h-5L8 10z" /><path d="M12 2v5M22 10h-6M15 20l-.5-5M9 20l.5-5M2 10h6" />
  </svg>
);

interface Props {
  game: CardGame;
  userId?: number;
  currency: string;
  onOpen: (join: boolean) => void;
  corner?: ReactNode;
  archived?: boolean;
}

export function GameCard({ game, userId, currency, onOpen, corner, archived }: Props) {
  const st = cardState(game, userId);
  return (
    <div role="button" tabIndex={0} data-testid="game-card" onClick={() => onOpen(false)}
      onKeyDown={e => { if (e.key === 'Enter') onOpen(false); }}
      className={`flex cursor-pointer flex-col gap-3 rounded-[20px] border border-border bg-surface p-3.5 shadow-soft transition-shadow hover:shadow-lift active:scale-[0.995] ${archived ? 'opacity-85' : ''}`}>
      <div className="flex items-center gap-3">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] bg-success-soft text-primary"><BallIcon /></div>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-[15px] font-bold">{game.title || game.ground_name}</span>
          <span className="text-[13px] leading-snug text-muted">{gameWhen(game)} <TimeToGame game={game} className="ml-0.5" /></span>
          <span className="truncate text-[13px] text-muted">{game.ground_name}</span>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1 self-start">
          <span data-testid="game-badge" className={`rounded-full px-2.5 py-1 text-xs font-bold ${st.tone === 'other' ? statusColor(game.status) : BADGE[st.tone]}`}>{st.badge}</span>
          {corner}
        </div>
      </div>
      {archived ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
          <span>{game.selected_players.length} players</span>
          {game.player_of_the_day && <span className="flex items-center gap-1 text-warning"><Trophy size={12} /> {game.player_of_the_day.name}</span>}
          {game.payment_summary.pending > 0 && <span className="text-danger">{game.payment_summary.pending} unpaid</span>}
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <div className="flex justify-between gap-2 text-xs text-muted">
              <span data-testid="game-spots">{st.spots}</span>
              {game.status !== 'cancelled' && <span className="shrink-0 font-semibold text-text">{formatMoney(game.per_person_amount ?? Math.ceil(game.cost_per_person - 0.001), game.currency || currency)} / player</span>}
            </div>
            <div className="h-1.5 rounded-full bg-surface-2"><div className={`h-1.5 rounded-full ${BAR[st.tone]}`} style={{ width: `${st.pct}%` }} /></div>
          </div>
          {game.player_of_the_day && (
            <div className="flex items-center gap-1 text-xs font-medium text-warning"><Trophy size={12} /> Player of the Day: {game.player_of_the_day.name}</div>
          )}
          <button type="button" disabled={st.action === 'none'} data-testid="game-cta"
            onClick={e => { e.stopPropagation(); onOpen(st.action === 'join'); }}
            className={`h-11 rounded-xl border text-sm font-bold transition-colors active:scale-[0.99] disabled:cursor-not-allowed ${CTA[st.tone]}`}>
            {st.cta}
          </button>
        </>
      )}
    </div>
  );
}

export function GameCardSkeleton() {
  return (
    <div className="flex animate-pulse flex-col gap-3 rounded-[20px] border border-border bg-surface p-3.5" data-testid="game-skeleton">
      <div className="flex items-center gap-3">
        <div className="h-12 w-12 rounded-[14px] bg-surface-2" />
        <div className="flex flex-1 flex-col gap-2"><div className="h-3.5 w-2/3 rounded bg-surface-2" /><div className="h-3 w-1/2 rounded bg-surface-2" /></div>
      </div>
      <div className="h-1.5 rounded-full bg-surface-2" />
      <div className="h-11 rounded-xl bg-surface-2" />
    </div>
  );
}
