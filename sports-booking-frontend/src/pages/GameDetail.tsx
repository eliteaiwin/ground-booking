import { useState, useEffect, useCallback, useRef, Fragment } from 'react';
import { SportTile } from '@/components/SportTile';
import { formatPhone, setPhoneHomeCountry } from '@/lib/phone';
import { useAuth } from '../context/AuthContext';
import { FeeBreakdownTable } from '@/components/CostBreakdown';
import { computeFeeBreakdown, type FeeBreakdown, type FeeSettings } from '@/lib/fees';
import { openCashfreeCheckout } from '@/lib/cashfree';
import { statusColor, statusLabel, timeToGame } from '../lib/gameStatus';
import { api, type GameInsights } from '../services/api';
import { ArchivedIcon } from '@/components/ArchivedIcon';
import { PlayerAvatar } from '../components/PlayerAvatar';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { ArrowLeft, Trophy, Users, Clock, MapPin, Phone, Star, Share2, MessageCircle, Bell, AlertTriangle, CreditCard, GripVertical, CheckCircle, Info, Banknote, Pencil, XCircle, Wallet, Trash2, Search, Plus, Copy, X, Check, Undo2, Lightbulb, ChevronDown, Eye, EyeOff } from 'lucide-react';
import CompleteGameDialog from './CompleteGameDialog';
import EditCompletedGameDialog from './EditCompletedGameDialog';
import { Player, formatPlayerDisplay } from '@/lib/player';
import { pitchLabel } from '@/lib/grounds';
import PlayerProfileDialog from '@/components/PlayerProfileDialog';
import { formatMoney, shareChangeText, currencySymbol } from '@/lib/currency';
import CurrencyIcon from '@/components/CurrencyIcon';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ShareDialog } from '@/components/InviteDialog';
import { PersonSearch } from '@/components/PersonSearch';
import { inviteUrl, installMessage, type AppLinks } from '@/lib/invite';
import MarkPaidDialog, { ProofViewer } from '@/components/MarkPaidDialog';
import PaymentCollectionChoice from '@/components/PaymentCollectionChoice';
import GameLog from '@/components/GameLog';
import GoalTimeInputs, { goalWindow, inGoalWindow, formatGoalTime } from '@/components/GoalTimeInputs';
import { PayTo, ReceiverSelect, type PublicReceiver } from '@/components/PaymentReceiver';
import { notify, appConfirm } from '@/lib/dialogs';

const sportIconSmall = (type: string) => {
  if (type === 'soccer' || type === 'football') return '\u26BD';
  if (type === 'cricket') return '\uD83C\uDFCF';
  if (type === 'badminton') return '\uD83C\uDFF8';
  if (type === 'basketball') return '\uD83C\uDFC0';
  if (type === 'hockey') return '\uD83C\uDFD2';
  return '\uD83C\uDFC5';
};

interface Team {
  id: number;
  team_name: string;
  team_order: number;
  jersey_color?: string;
}

const JERSEY_COLORS = ['Blue', 'Green', 'Yellow', 'Red', 'White', 'Black', 'Blue/Black', 'Black/White', 'Bibs - Green or Red'];
/** Blue and Black look alike on the pitch, so they count as one shade. */
const jerseyShades = (c: string) => c.replace('Bibs - ', '').replace(' or ', '/').split('/')
  .filter(Boolean).map(p => (p === 'Blue' || p === 'Black' ? 'Dark' : p));
const jerseysClash = (a: string, b: string) => jerseyShades(a).some(s => jerseyShades(b).includes(s));
const JERSEY_HEX: Record<string, string> = {
  Blue: '#2563eb', Green: '#16a34a', Yellow: '#facc15', Red: '#dc2626', White: '#ffffff', Black: '#111827',
};

function JerseySwatch({ color }: { color?: string }) {
  if (!color) return null;
  const [a, b = a] = color.replace('Bibs - ', '').replace(' or ', '/').split('/').map(c => JERSEY_HEX[c] || '#9ca3af');
  return <span className="inline-block w-3.5 h-3.5 rounded-full border border-gray-400 shrink-0"
    style={{ background: `linear-gradient(90deg, ${a} 50%, ${b} 50%)` }} aria-hidden />;
}

function JerseyPicker({ value, taken, onChange, testId }: { value: string; taken: string[]; onChange: (v: string) => void; testId?: string }) {
  return (
    <Select value={value || 'none'} onValueChange={v => onChange(v === 'none' ? '' : v)}>
      <SelectTrigger className="w-40 shrink-0" data-testid={testId}><SelectValue placeholder="Jersey" /></SelectTrigger>
      <SelectContent>
        <SelectItem value="none">No jersey</SelectItem>
        {JERSEY_COLORS.filter(c => c === value || !taken.some(t => jerseysClash(c, t))).map(c => (
          <SelectItem key={c} value={c}><span className="flex items-center gap-2"><JerseySwatch color={c} /> {c}</span></SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const NOMINATION_COLOR = { self: 'text-green-600', moderator: 'text-blue-600', guest: 'text-purple-600' } as const;

const longDateTime = (ts?: string | null): string => {
  if (!ts) return '';
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(ts) ? ts : `${ts.replace(' ', 'T')}Z`);
  if (isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getDate()}-${d.toLocaleString('en-US', { month: 'short' })} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

function nomination(player: Player): { tone: keyof typeof NOMINATION_COLOR; text: string } {
  const who = player.display_name || player.name.split(' ')[0];
  const when = longDateTime(player.joined_at);
  const on = when ? ` on ${when}` : '';
  if (player.guest_label) {
    return { tone: 'guest', text: `${who} came as ${player.guest_label}, guest of ${player.nominated_by_name || 'another player'}${on}` };
  }
  if (player.is_guest) {
    return { tone: 'guest', text: `Guest of ${player.nominated_by_name || 'another player'}, who pays for them. Added${on}` };
  }
  if (player.nominated_by != null && player.nominated_by !== player.user_id) {
    return { tone: 'moderator', text: `Moderator ${player.nominated_by_name || 'someone'} nominated ${who}${on}` };
  }
  return { tone: 'self', text: `${who} nominated self${on}` };
}

// Tap (or hover on desktop) shows who nominated the player and when; the photo opens the player popup.
// green = self-nominated, blue = nominated by a moderator.
function PlayerInfoButton({ player }: { player: Player }) {
  const { tone, text: info } = nomination(player);
  const [tip, , ref, hover, toggle] = useTip();
  return (
    <span ref={ref} className="relative inline-flex" {...hover}>
      <button
        type="button"
        data-testid="player-info"
        aria-label="Nomination details"
        className={`transition-colors ${NOMINATION_COLOR[tone]}`}
        onClick={toggle}
      >
        <Info size={14} />
      </button>
      {tip && info && (
        <span role="tooltip" className="absolute right-0 bottom-full mb-1 z-20 w-56 rounded bg-gray-900 text-white text-xs px-2 py-1 shadow">
          {info}
        </span>
      )}
    </span>
  );
}

function timeToStart(date: string, time: string): string {
  const mins = Math.round((new Date(`${date}T${time || '00:00'}`).getTime() - Date.now()) / 60000);
  if (isNaN(mins)) return 'Are you sure you want to cancel this game?';
  if (mins <= 0) return 'The game has already started. Are you sure you want to cancel?';
  const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
  const parts = [d && `${d} day${d > 1 ? 's' : ''}`, h && `${h} hour${h > 1 ? 's' : ''}`, !d && m && `${m} minute${m > 1 ? 's' : ''}`].filter(Boolean);
  return `${parts.join(' ')} to start the game. Are you sure you want to cancel?`;
}

// Red x removes the player; grey x means this user can't remove them.
function RemovePlayerButton({ allowed, paid, onRemove }: { allowed: boolean; paid?: boolean; onRemove: () => void }) {
  if (allowed && paid) {
    return (
      <button type="button" aria-label="Already paid" title="Already paid – can't remove" data-testid="remove-player-paid"
        onClick={() => notify("This player has already paid, so their name can't be removed.")} className="text-gray-300">
        <X size={15} />
      </button>
    );
  }
  return allowed ? (
    <button type="button" aria-label="Remove player" data-testid="remove-player" onClick={onRemove} className="text-red-500 hover:text-red-700">
      <X size={15} />
    </button>
  ) : (
    <span title="You can't remove this player" data-testid="remove-player-disabled" className="text-gray-300 cursor-not-allowed">
      <X size={15} />
    </span>
  );
}

const shortDateTime = (iso?: string | null): string => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

// Tooltip: opens on hover (desktop) or tap; a click keeps it open so its links can be clicked.
// Only one open at a time; closes on a click/tap anywhere outside it. Hover waits briefly so
// passing over another icon on the way to a tooltip's link doesn't swap tooltips.
let tipSeq = 0;
function useTip() {
  const [tip, setTipState] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const id = useRef(0);
  const pinned = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  if (!id.current) id.current = ++tipSeq;
  const setTip = (v: boolean | ((t: boolean) => boolean)) => { clearTimeout(timer.current); setTipState(v); };
  useEffect(() => {
    if (!tip) { pinned.current = false; return; }
    window.dispatchEvent(new CustomEvent('tip-open', { detail: { id: id.current, pinned: pinned.current } }));
    const onOther = (e: Event) => {
      const d = (e as CustomEvent<{ id: number; pinned: boolean }>).detail;
      if (d.id !== id.current && (d.pinned || !pinned.current)) setTipState(false);
    };
    const onDown = (e: PointerEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setTipState(false); };
    window.addEventListener('tip-open', onOther);
    document.addEventListener('pointerdown', onDown);
    return () => { window.removeEventListener('tip-open', onOther); document.removeEventListener('pointerdown', onDown); };
  }, [tip]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const hover = {
    onPointerEnter: (e: { pointerType: string }) => {
      if (e.pointerType !== 'mouse') return;
      clearTimeout(timer.current);
      if (!tip) timer.current = setTimeout(() => setTipState(true), 200);
    },
    onPointerLeave: (e: { pointerType: string }) => {
      if (e.pointerType !== 'mouse') return;
      clearTimeout(timer.current);
      if (!pinned.current) timer.current = setTimeout(() => setTipState(false), 400);
    },
  };
  const toggle = () => {
    clearTimeout(timer.current);
    if (tip && pinned.current) setTipState(false);
    else if (tip) { pinned.current = true; window.dispatchEvent(new CustomEvent('tip-open', { detail: { id: id.current, pinned: true } })); }
    else { pinned.current = true; setTipState(true); }
  };
  return [tip, setTip, ref, hover, toggle] as const;
}

// Cash icon beside a player: red = due, green = paid, amber = paid too little or too much.
// Hover (desktop) or tap (phone) shows the details.
function PaymentIcon({ pd, share, confirmed, due, currency, onSettle, onViewProof, hasReceiver = false, onReceived, onConfirmProof, onRejectProof }: {
  pd?: PaymentDetail; share: number; confirmed: boolean; due: boolean; currency: string; onSettle?: (amount: string) => void; onViewProof?: () => void;
  hasReceiver?: boolean; onReceived?: (ok: boolean) => void; onConfirmProof?: () => void; onRejectProof?: () => void;
}) {
  const [tip, setTip, tipRef, tipHover, toggleTip] = useTip();
  const paid = pd?.paid_amount || 0;
  const online = pd?.paid_via === 'online';
  const received = hasReceiver && paid > 0 && (online || (pd?.received_amount || 0) >= paid - 0.001);
  const excess = pd?.excess || 0;
  const pending = pd?.pending || 0;
  const rs = (n: number) => `${formatMoney(Math.ceil(n - 0.001), currency)}`;
  const owed = pd ? pending : share;
  let color = due ? 'text-red-500' : 'text-gray-300';
  let text = due ? `Due ${rs(owed)}` : `${rs(owed)} to pay after the game`;
  const refund = !!pd?.refund_due && paid > 0;
  const awaiting = pd?.proof_status === 'pending' && pending > 0;
  if (awaiting) {
    color = 'text-blue-500';
    text = `Says they paid ${rs(pending)}: awaiting confirmation by the moderator.`;
  } else if (refund) {
    color = 'text-purple-600';
    text = `Game cancelled: refund of ${rs(paid)} due. Offline settlement to be done by the Payment Receiver.`;
  } else if (pd && excess > 0) {
    color = 'text-amber-500';
    text = `Paid ${rs(paid)}, excess ${rs(excess)}. Share is ${rs(pd.amount)}.`;
  } else if (pd && paid > 0 && pending > 0) {
    color = 'text-amber-500';
    text = `Paid ${rs(paid)}, remaining ${rs(pending)}. Share is ${rs(pd.amount)}.`;
  } else if ((pd && pending <= 0 && paid > 0) || confirmed) {
    color = 'text-green-600';
    const when = shortDateTime(pd?.paid_at);
    if (pd?.paid_via === 'moderator') text = `Moderator ${pd.paid_by_name || ''} marked it as paid${when ? ` on ${when}` : ''}`.replace('  ', ' ');
    else if (pd?.paid_via === 'online') text = `Paid ${rs(paid)} online by Self${when ? ` on ${when}` : ''}`;
    else if (pd?.paid_via === 'self') text = `Paid ${rs(paid)} by Self${when ? ` on ${when}` : ''}`;
    else text = pd ? `Paid ${rs(paid)}${when ? ` on ${when}` : ''}` : 'Paid';
  }
  return (
    <span ref={tipRef} className="relative inline-flex" {...tipHover}>
      <button type="button" className={color} data-testid="payment-icon" aria-label={text} onClick={toggleTip}>
        <span className="relative inline-flex">
          {refund ? <Undo2 size={16} data-testid="refund-icon" /> : <Banknote size={16} />}
          {received && !refund && (
            <span className="absolute -top-1.5 -right-1.5 bg-green-600 text-white rounded-full p-[1px]" data-testid="received-tick">
              <Check size={8} strokeWidth={4} />
            </span>
          )}
        </span>
      </button>
      {tip && (
        <span role="tooltip" onClick={() => setTip(false)} className="absolute right-0 top-full mt-1 z-20 w-56 rounded bg-gray-900 text-white text-xs px-2 py-1 shadow">
          {text}
          {received && !online && !refund && (
            <span className="block mt-1 text-green-300" data-testid="received-note">
              ✓ {pd?.received_by_name?.split(' ')[0] || 'The receiver'} verified the receiving of payment too.
            </span>
          )}
          {onReceived && paid > 0 && !received && (
            <span className="flex gap-2 mt-1">
              <button type="button" className="px-2 py-0.5 rounded bg-green-600 font-medium" data-testid="confirm-received"
                onClick={(e) => { e.stopPropagation(); setTip(false); onReceived(true); }}>Received ✓</button>
              <button type="button" className="px-2 py-0.5 rounded bg-red-600 font-medium" data-testid="not-received"
                onClick={(e) => { e.stopPropagation(); setTip(false); onReceived(false); }}>Not received</button>
            </span>
          )}
          {awaiting && (onConfirmProof || onRejectProof) && (
            <span className="flex gap-2 mt-1">
              {onConfirmProof && <button type="button" className="px-2 py-0.5 rounded bg-green-600 font-medium" data-testid="confirm-proof"
                onClick={(e) => { e.stopPropagation(); setTip(false); onConfirmProof(); }}>Confirm paid</button>}
              {onRejectProof && <button type="button" className="px-2 py-0.5 rounded bg-red-600 font-medium" data-testid="reject-proof"
                onClick={(e) => { e.stopPropagation(); setTip(false); onRejectProof(); }}>Reject</button>}
            </span>
          )}
          {(pd?.has_proof || !!pd?.proof_note) && onViewProof && (
            <button type="button" className="block mt-1 underline font-medium text-green-300" data-testid="view-proof"
              onClick={(e) => { e.stopPropagation(); setTip(false); onViewProof(); }}>
              View payment details
            </button>
          )}
          {excess > 0 && onSettle && (
            <button type="button" className="block mt-1 underline font-medium text-amber-300"
              onClick={(e) => { e.stopPropagation(); setTip(false); onSettle(String(Math.ceil(excess - 0.001))); }}>
              Settle (returned offline)
            </button>
          )}
        </span>
      )}
    </span>
  );
}

const PREF_LABEL = ['', '1st', '2nd', '3rd'];

interface PlayerStats { games_played?: number; total_goals?: number; potd_wins?: number; overall_potd_rank?: number | null }

// Completed game: the Player of the Day with photo, votes in this game and career stats.
function PotdCard({ game, playerId, result, onOpen }: { game: Game; playerId: number; result?: POTDResult; onOpen: () => void }) {
  const [stats, setStats] = useState<PlayerStats | null>(null);
  useEffect(() => { api.getPlayerStats(playerId).then(setStats).catch(() => setStats(null)); }, [playerId]);
  const p = [...game.selected_players, ...game.waiting_list].find(x => x.user_id === playerId);
  const name = p ? (p.display_name || p.name) : (result?.name || game.player_of_the_day?.name || 'Player');
  const o = stats;
  const stat = (label: string, v?: number | null) => (
    <div className="text-center"><div className="text-base font-bold text-yellow-800">{v ?? 0}</div><div className="text-[10px] text-yellow-700">{label}</div></div>
  );
  return (
    <Card className="border-yellow-300 bg-gradient-to-br from-yellow-50 to-amber-100" data-testid="potd-card">
      <CardContent className="p-4">
        <div className="flex items-center gap-3">
          <button type="button" onClick={onOpen} aria-label={`Open ${name}'s profile`}>
            <PlayerAvatar photo={p?.photo} gender={p?.gender} size="lg" alt={name} />
          </button>
          <div className="flex-1 min-w-0">
            <div className="text-xs font-semibold text-yellow-700 flex items-center gap-1"><Trophy size={14} /> Player of the Day</div>
            <div className="text-lg font-bold text-gray-900 truncate">{name}</div>
            {result && result.points > 0 ? (
              <div className="text-xs text-gray-600">
                {result.points} {result.points === 1 ? 'pt' : 'pts'} in this game
                {result.first_pref > 0 && ` · 1st: ${result.first_pref}`}{result.second_pref > 0 && ` · 2nd: ${result.second_pref}`}{result.third_pref > 0 && ` · 3rd: ${result.third_pref}`}
              </div>
            ) : <div className="text-xs text-gray-600">Picked by the moderator</div>}
          </div>
        </div>
        {o && (
          <div className="grid grid-cols-4 gap-2 mt-3 pt-3 border-t border-yellow-200" data-testid="potd-stats">
            {stat('Games', o.games_played)}{stat('Goals', o.total_goals)}{stat('POTD wins', o.potd_wins)}{stat('Rank', o.overall_potd_rank)}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// POTD points badge; hover (desktop) or tap (phone) shows how the points add up.
// Lists every voter with their preference and points.
function PotdPointsBadge({ result }: { result: POTDResult }) {
  const [tip, setTip, tipRef, tipHover, toggleTip] = useTip();
  const counts = ([[1, result.first_pref, 3], [2, result.second_pref, 2], [3, result.third_pref, 1]] as const)
    .filter(([, n]) => n > 0);
  return (
    <span ref={tipRef} className="relative inline-flex" {...tipHover}>
      <button type="button" data-testid="potd-points" onClick={toggleTip}>
        <Badge variant="outline" className="text-xs text-yellow-700 border-yellow-300">
          <Star size={10} className="mr-0.5" />{result.points} pts
        </Badge>
      </button>
      {tip && (
        <span role="tooltip" onClick={() => setTip(false)} className="absolute right-0 top-full mt-1 z-20 w-56 rounded bg-gray-900 text-white text-xs px-2 py-1.5 shadow">
          <span className="block font-semibold mb-1">POTD votes</span>
          {result.voters
            ? result.voters.map(v => (
              <span key={`${v.voter_id}-${v.preference}`} className="flex justify-between gap-2">
                <span className="truncate">{v.voter_name}: {PREF_LABEL[v.preference]}</span><span>{v.points} pts</span>
              </span>
            ))
            : counts.map(([pref, n, pts]) => (
              <span key={pref} className="flex justify-between gap-2">
                <span>{PREF_LABEL[pref]} choice × {n}</span><span>{n * pts} pts</span>
              </span>
            ))}
          <span className="flex justify-between gap-2 border-t border-gray-600 mt-1 pt-1 font-semibold">
            <span>Total</span><span>{result.points} pts</span>
          </span>
          <span className="block text-gray-400 mt-1">1st = 3 pts, 2nd = 2 pts, 3rd = 1 pt</span>
        </span>
      )}
    </span>
  );
}

interface PaymentDetail {
  user_id: number;
  name: string;
  status: string;
  amount: number;
  paid_amount: number;
  pending: number;
  excess?: number;
  paid_at: string | null;
  paid_by?: number | null;
  paid_by_name?: string;
  paid_via?: string;
  has_proof?: boolean;
  proof_status?: string;
  proof_note?: string;
  received_amount?: number;
  received_by_name?: string;
  refund_due?: boolean;
}

interface Game {
  ground_country_code?: string;
  id: number;
  game_code: string;
  title: string;
  sport_type: string;
  ground_name: string;
  pitch_format: string;
  pitch_number: number;
  game_date: string;
  game_time: string;
  max_players: number;
  cost_per_person: number;
  currency?: string;
  base_ground_cost: number;
  ground_cost: number;
  per_person_amount: number;
  payments_enabled: boolean;
  payment_surcharge_percent: number;
  payment_gst_percent?: number;
  payment_commission_percent?: number;
  payment_app_fee_gst_percent?: number;
  payment_collection?: string;
  online_payment_ready?: boolean;
  fee_breakdown?: FeeBreakdown | null;
  ground_confirmed?: boolean;
  confirmed_announced?: boolean;
  cancel_reason?: string | null;
  in_confirm_window?: boolean;
  moderator_group_name?: string | null;
  payment_mode?: string;
  payment_timing: string;
  status: string;
  quit_penalty_hours: number;
  duration_minutes: number;
  is_archived: boolean;
  is_past?: boolean;
  roster_locked?: boolean;
  roster_edit_days?: number;
  late_quit_hours?: number;
  late_quit_now?: boolean;
  my_guest_limit?: number;
  hidden_from_players?: boolean;
  allow_position_selection?: boolean;
  ground_map_url?: string;
  show_quit_penalty?: boolean;
  pay_first_enabled?: boolean;
  awaiting_payment?: (Player & { due?: number })[];
  payee: { id: number; name: string; phone: string } | null;
  receiver?: PublicReceiver | null;
  is_receiver?: boolean;
  created_by: number;
  created_by_name: string;
  created_at?: string;
  selected_players: Player[];
  waiting_list: Player[];
  teams: Team[];
  payment_summary: { total: number; paid: number; pending: number };
  payment_details: PaymentDetail[];
  player_of_the_day: { player_id: number; name: string; votes: number } | null;
  potd_player_id?: number | null;
  game_score: {
    team_a_id: number | null; team_a_name: string; team_a_score: number;
    team_b_id: number | null; team_b_name: string; team_b_score: number;
  } | null;
  goal_scorers: { user_id: number; name: string; display_name?: string; phone: string; goals: number; own_goals: number; goal_times?: string[]; own_goal_times?: string[] }[];
  note_before_players: string;
  note_after_players: string;
}

interface UserItem {
  id: number;
  name: string;
  first_name?: string;
  last_name?: string;
  display_name?: string;
  phone: string;
  email?: string;
  profile_pic?: string;
  roles: string[];
}

interface POTDResult {
  player_id: number;
  name: string;
  first_name: string;
  points: number;
  total_votes: number;
  first_pref: number;
  second_pref: number;
  third_pref: number;
  tied?: boolean;
  voters?: { voter_id: number; voter_name: string; preference: number; points: number }[];
}

interface POTDData {
  results: POTDResult[];
  man_of_the_match: { player_id: number; name: string; points: number; tied: boolean; players?: POTDResult[] } | null;
  my_votes: { player_id: number; preference: number }[];
  voting_open: boolean;
  voting_deadline: string | null;
}



interface Props {
  gameId: number;
  onBack: () => void;
  openTab?: string;
  onOpenGame?: (gameId: number) => void;
}

function TentativeBadge({ onRemove }: { onRemove?: () => void }) {
  return (
    <span className="relative ml-1 inline-flex align-middle">
      <span title="Tentative" data-testid="tentative-badge"
        className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-amber-500 text-white text-[10px] font-bold">T</span>
      {onRemove && (
        <button type="button" aria-label="I will definitely play" data-testid="tentative-remove" onClick={onRemove}
          className="absolute -top-1.5 -right-1.5 w-3 h-3 rounded-full bg-gray-700 text-white flex items-center justify-center ring-1 ring-white">
          <X size={8} strokeWidth={3} />
        </button>
      )}
    </span>
  );
}

export default function GameDetail({ gameId, onBack, openTab = '', onOpenGame }: Props) {
  const { user, isAdmin, isModerator, isGroundManagement, isReadOnly } = useAuth();
  useEffect(() => () => setPhoneHomeCountry(), []);
  const [game, setGame] = useState<Game | null>(null);
  const [allUsers, setAllUsers] = useState<UserItem[]>([]);
  const [userListDenied, setUserListDenied] = useState(false);
  const [searchedUsers, setSearchedUsers] = useState<UserItem[]>([]);
  const [waitingOpen, setWaitingOpen] = useState(false);
  const [potdFirstPref, setPotdFirstPref] = useState('');
  const [potdSecondPref, setPotdSecondPref] = useState('');
  const [potdThirdPref, setPotdThirdPref] = useState('');
  const [potdResults, setPotdResults] = useState<POTDResult[]>([]);
  const [potdMyVotes, setPotdMyVotes] = useState<{ player_id: number; preference: number }[]>([]);
  const [potdVotingOpen, setPotdVotingOpen] = useState(true);
  const [potdDeadline, setPotdDeadline] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState('');
  const [confirmPlayOpen, setConfirmPlayOpen] = useState(false);
  const [markTentOpen, setMarkTentOpen] = useState(false);
  const [modTentOpen, setModTentOpen] = useState(false);
  const [modTentQuery, setModTentQuery] = useState('');
  const [error, setError] = useState('');
  const [showEditGame, setShowEditGame] = useState(false);
  const [confirmCompleted, setConfirmCompleted] = useState<'edit' | 'delete' | null>(null);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [editPayeeUserId, setEditPayeeUserId] = useState('');
  const [editReceiverId, setEditReceiverId] = useState('0');
  const [editQuitPenalty, setEditQuitPenalty] = useState('0');
  const [editPaymentMode, setEditPaymentMode] = useState('postpaid');
  const [editPaymentCollection, setEditPaymentCollection] = useState('offline');
  const [proofGameOpen, setProofGameOpen] = useState(false);
  const [payPreview, setPayPreview] = useState<FeeBreakdown | null>(null);
  const [proofUrl, setProofUrl] = useState('');
  const [proofNote, setProofNote] = useState('');
  const [showShare, setShowShare] = useState(false);
  const [appLinks, setAppLinks] = useState<AppLinks | null>(null);
  const [showRemind, setShowRemind] = useState(false);
  const [showCostBreakdown, setShowCostBreakdown] = useState(false);
  const [editGroundCost, setEditGroundCost] = useState('');
  const [editNoteBefore, setEditNoteBefore] = useState('');
  const [editNoteAfter, setEditNoteAfter] = useState('');
  const [teamCount, setTeamCount] = useState('2');
  const [teamNames, setTeamNames] = useState<string[]>(['Team A', 'Team B']);
  const [teamColors, setTeamColors] = useState<string[]>(['', '']);
  const [showTeamForm, setShowTeamForm] = useState(false);
  const [dragPlayer, setDragPlayer] = useState<Player | null>(null);
  const [quitPenaltyInfo, setQuitPenaltyInfo] = useState<{has_penalty: boolean; must_pay: boolean; hours_until_game?: number; quit_penalty_hours?: number} | null>(null);
  const [showQuitConfirm, setShowQuitConfirm] = useState(false);
  const [lateQuitWarning, setLateQuitWarning] = useState<'' | 'wl' | 'declined'>('');
  const [showJoinConfirm, setShowJoinConfirm] = useState(false);
  const [joinTentative, setJoinTentative] = useState(false);
  const [guestName, setGuestName] = useState('');
  const [guestOpen, setGuestOpen] = useState(false);
  const [firstTimeAlert, setFirstTimeAlert] = useState<string | null>(null);
  const [showCancelPreview, setShowCancelPreview] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [addPlayerSearch, setAddPlayerSearch] = useState('');
  useEffect(() => {
    const term = addPlayerSearch.trim();
    if (!userListDenied || term.length < 2) { setSearchedUsers([]); return; }
    const t = setTimeout(() => {
      api.playerSearch(term).then((u: UserItem[]) => setSearchedUsers(u)).catch(() => setSearchedUsers([]));
    }, 300);
    return () => clearTimeout(t);
  }, [addPlayerSearch, userListDenied]);
  const [addingPlayerId, setAddingPlayerId] = useState<number | null>(null);
  const [cancelPreview, setCancelPreview] = useState<{
    confirmed_players: number; total_players: number; paid_players: number; refund_amount: number;
    unverified_paid?: string[]; receiver_name?: string;
    title: string; ground_name: string; game_date: string; game_time: string;
  } | null>(null);
  const [showScoreDialog, setShowScoreDialog] = useState(false);
  const [teamAScore, setTeamAScore] = useState(0);
  const [teamBScore, setTeamBScore] = useState(0);
  const [goalScorers, setGoalScorers] = useState<Record<number, number>>({});
  const [scoreStep, setScoreStep] = useState<'scores' | 'scorers'>('scores');
  const [showCompleteDialog, setShowCompleteDialog] = useState(false);
  const [showEditResultDialog, setShowEditResultDialog] = useState(false);
  const [goalTimes, setGoalTimes] = useState<Record<number, string[]>>({});
  const [insights, setInsights] = useState<GameInsights>({ auto: [], notes: [] });
  const [scoreOpen, setScoreOpen] = useState(false);
  const [insightsOpen, setInsightsOpen] = useState(false);
  const [noteText, setNoteText] = useState('');
  const insightsKey = game?.status === 'completed' ? JSON.stringify(game.goal_scorers) + JSON.stringify(game.game_score) : '';
  useEffect(() => {
    if (!insightsKey) { setInsights({ auto: [], notes: [] }); return; }
    api.getGameInsights(gameId).then(setInsights).catch(() => setInsights({ auto: [], notes: [] }));
  }, [gameId, insightsKey]);
  const [pendingPlayedUserIds, setPendingPlayedUserIds] = useState<number[] | null>(null);
  const [showPaymentDetails, setShowPaymentDetails] = useState(false);
  // A player who still owes on a completed game sees Payment Details ticked (with their Mark as paid); once paid it goes back to unticked.
  const myDue = !!game && game.status === 'completed'
    && game.selected_players.some(p => p.user_id === user?.id && p.payment_confirmed !== 1);
  const myDueKey = game ? `${game.id}:${myDue}` : '';
  const lastDueKey = useRef('');
  useEffect(() => {
    if (!myDueKey || myDueKey === lastDueKey.current) return;
    lastDueKey.current = myDueKey;
    setShowPaymentDetails(myDue);
  }, [myDueKey, myDue]);
  // Opened from a "Payment due" phone push: show Payment Details and scroll to it
  const openedTab = useRef(false);
  useEffect(() => {
    if (!game || openTab !== 'payment' || openedTab.current) return;
    openedTab.current = true;
    if (game.status === 'completed') setShowPaymentDetails(true);
    setTimeout(() => document.getElementById('players-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
  }, [game, openTab]);
  const [playersTab, setPlayersTab] = useState<'current' | 'log'>('current');
  const [markPaidPlayerId, setMarkPaidPlayerId] = useState<number | null>(null);
  const [markPaidComment, setMarkPaidComment] = useState('');
  const [profileUserId, setProfileUserId] = useState<number | null>(null);

  const currency = currencySymbol(game?.currency || user?.currency);

  useEffect(() => {
    loadGame();
  }, [gameId]);

  // "Join game" on a Home card opens the game with the join question already showing.
  useEffect(() => {
    if (!game || sessionStorage.getItem('open_join_game') !== String(game.id)) return;
    sessionStorage.removeItem('open_join_game');
    const mine = [...game.selected_players, ...game.waiting_list].some(p => p.user_id === user?.id);
    if (!mine && game.status === 'voting_open') { setJoinTentative(false); setShowJoinConfirm(true); }
  }, [game?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!game || sessionStorage.getItem('open_cancel_game') !== String(game.id)) return;
    sessionStorage.removeItem('open_cancel_game');
    if (!(isModerator || isAdmin)) return;
    api.cancelGamePreview(game.id)
      .then(preview => { setCancelPreview(preview); setCancelReason(''); setShowCancelPreview(true); })
      .catch(() => {});
  }, [game?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadGame = async () => {
    try {
      const [gameData, usersData] = await Promise.all([
        api.getGame(gameId),
        api.listUsers().catch(() => null),
      ]);
      setPhoneHomeCountry(gameData.ground_country_code); setGame(gameData);
      setAllUsers(usersData || []);
      setUserListDenied(usersData === null);
      if (gameData.status === 'completed') {
        try {
          const potd: POTDData = await api.getPOTD(gameId);
          setPotdResults(potd.results || []);
          setPotdMyVotes(potd.my_votes || []);
          setPotdVotingOpen(potd.voting_open !== false);
          setPotdDeadline(potd.voting_deadline || null);
          // Pre-fill existing votes
          if (potd.my_votes && potd.my_votes.length > 0) {
            const v1 = potd.my_votes.find(v => v.preference === 1);
            const v2 = potd.my_votes.find(v => v.preference === 2);
            const v3 = potd.my_votes.find(v => v.preference === 3);
            if (v1) setPotdFirstPref(String(v1.player_id));
            if (v2) setPotdSecondPref(String(v2.player_id));
            if (v3) setPotdThirdPref(String(v3.player_id));
          }
        } catch { /* ignore */ }
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const myAwaiting = game?.awaiting_payment?.find(p => p.user_id === user?.id);
  const isPlayerInGame = game?.selected_players.some(p => p.user_id === user?.id) ||
    game?.waiting_list.some(p => p.user_id === user?.id) || !!myAwaiting;
  const isSelectedPlayer = game?.selected_players.some(p => p.user_id === user?.id);
  const canModTent = isModerator || isAdmin;
  const myPlayerRecord = game?.selected_players.find(p => p.user_id === user?.id) || game?.waiting_list.find(p => p.user_id === user?.id);
  const myTentative = !!myPlayerRecord?.tentative && game?.status !== 'completed';
  const myGuests = [...(game?.selected_players ?? []), ...(game?.waiting_list ?? [])].filter(p => p.is_guest && p.guest_of === user?.id);
  const guestLimit = game?.my_guest_limit ?? 0;

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('[data-context-menu]')) setMarkPaidPlayerId(null);
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  const openProfile = (userId: number) => setProfileUserId(userId);

  const payOnline = (gameId: number) =>
    handleAction('pay', async () => {
      const order = await api.createPaymentOrder(gameId);
      const sdkError = await openCashfreeCheckout(order);
      const result = await api.verifyPaymentOrder(order.order_id);
      if (result.status !== 'paid') {
        throw new Error(sdkError || 'Payment not completed. If money was deducted, it will update here automatically.');
      }
    });

  const handleAction = async (action: string, fn: () => Promise<unknown>) => {
    setActionLoading(action);
    setError('');
    try {
      await fn();
      await loadGame();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setActionLoading('');
    }
  };

  const handleDelete = async () => {
    setActionLoading('delete');
    setError('');
    try {
      await api.deleteGame(game!.id);
      setShowDeleteConfirm(false);
      onBack();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setActionLoading('');
    }
  };

  const handleEditResult = async (payload: {
    played_user_ids: number[];
    team_scores?: { team_id: number; score: number }[];
    team_assignments?: Record<number, number | null>;
    goal_scorers?: { user_id: number; goals: number; own_goals: number; goal_times?: string[]; own_goal_times?: string[] }[];
    potd_user_id?: number | null;
  }) => {
    await handleAction('edit-result', () => api.editCompletedGame(game!.id, payload));
    setShowEditResultDialog(false);
  };

  const myGuestIds = new Set(myGuests.map(g => g.user_id));
  const otherWaiting = (game?.waiting_list ?? []).filter(p => p.user_id !== user?.id && !myGuestIds.has(p.user_id));
  const freedPlaces = (isSelectedPlayer ? 1 : 0) + (game?.selected_players ?? []).filter(p => myGuestIds.has(p.user_id)).length;
  const guestNames = myGuests.map(g => g.name).join(', ');

  const handleQuitClick = async () => {
    const confirmed = !!game?.selected_players.some(p => p.user_id === user?.id);
    if (game?.late_quit_now && freedPlaces > 0 && !(isModerator || isAdmin)) {
      setShowQuitConfirm(false);
      setLateQuitWarning(otherWaiting.length >= freedPlaces && otherWaiting.length > 0 ? 'wl' : 'declined');
      return;
    }
    if (confirmed && game?.status === 'in_progress' && game?.quit_penalty_hours > 0) {
      try {
        const info = await api.checkQuitPenalty(game.id);
        setQuitPenaltyInfo(info);
        setShowQuitConfirm(true);
      } catch {
        setShowQuitConfirm(true);
      }
    } else {
      setQuitPenaltyInfo(null);
      setShowQuitConfirm(true);
    }
  };

  const confirmQuit = () => {
    setShowQuitConfirm(false);
    handleAction('quit', () => api.quitGame(game!.id));
  };

  const handlePlayersSelected = (playedUserIds: number[]) => {
    if (game?.sport_type === 'soccer' && game?.teams.length >= 2) {
      setPendingPlayedUserIds(playedUserIds);
      setTeamAScore(0);
      setTeamBScore(0);
      setGoalScorers({});
      setGoalTimes({});
      setScoreStep('scores');
      setShowScoreDialog(true);
    } else {
      handleAction('complete', () => api.completeGame(game!.id, { played_user_ids: playedUserIds }));
    }
  };

  const handleCreateTeams = async () => {
    const names = teamNames.slice(0, parseInt(teamCount));
    await handleAction('create-teams', () => api.createTeams(game!.id, names, teamColors.slice(0, names.length)));
  };

  const handleMovePlayer = async (playerUserId: number, teamId: number | null) => {
    await handleAction('move-player', () => api.movePlayerToTeam(game!.id, playerUserId, teamId));
  };

  const handleDeleteTeams = async () => {
    await handleAction('delete-teams', () => api.deleteTeams(game!.id));
  };

  const handleTeamCountChange = (val: string) => {
    const count = parseInt(val);
    setTeamCount(val);
    const names = [...teamNames];
    const labels = ['Team A', 'Team B', 'Team C', 'Team D'];
    while (names.length < count) names.push(labels[names.length] || `Team ${names.length + 1}`);
    setTeamNames(names.slice(0, count));
    setTeamColors(c => [...c, '', '', '', ''].slice(0, count));
  };

  const handleDragStart = useCallback((player: Player) => {
    setDragPlayer(player);
  }, []);

  const handleDrop = useCallback((teamId: number | null) => {
    if (dragPlayer) {
      handleMovePlayer(dragPlayer.user_id, teamId);
      setDragPlayer(null);
    }
  }, [dragPlayer]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
  }, []);

  const canCreateTeams = game && (isAdmin || isModerator) &&
    (game.status === 'voting_open' || game.status === 'in_progress') &&
    game.selected_players.length >= Math.ceil(game.max_players * 0.7);

  const formatGameDate = (dateStr: string) => {
    try {
      const d = new Date(dateStr + 'T00:00:00');
      const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      return `${days[d.getDay()]} ${String(d.getDate()).padStart(2, '0')}-${months[d.getMonth()]}-${String(d.getFullYear()).slice(-2)}`;
    } catch {
      return dateStr;
    }
  };

  const formatTime12h = (timeStr: string) => {
    try {
      const [h, m] = timeStr.split(':').map(Number);
      const ampm = h >= 12 ? 'PM' : 'AM';
      const hour = h % 12 || 12;
      return `${String(hour).padStart(2, '0')}:${String(m).padStart(2, '0')} ${ampm}`;
    } catch {
      return timeStr;
    }
  };

  const getReportingTime = (timeStr: string) => {
    try {
      const [h, m] = timeStr.split(':').map(Number);
      let totalMin = h * 60 + m - 15;
      if (totalMin < 0) totalMin += 24 * 60;
      const rh = Math.floor(totalMin / 60);
      const rm = totalMin % 60;
      const ampm = rh >= 12 ? 'PM' : 'AM';
      const hour = rh % 12 || 12;
      return `${String(hour).padStart(2, '0')}:${String(rm).padStart(2, '0')} ${ampm}`;
    } catch {
      return timeStr;
    }
  };

  const generateStatusMsg = () => {
    const sportLabel = game!.sport_type.charAt(0).toUpperCase() + game!.sport_type.slice(1);
    const icon = sportIconSmall(game!.sport_type);
    const duration = game!.duration_minutes || 90;

    let msg = `Ground: ${game!.ground_name} (${sportLabel} - ${icon})\n`;
    msg += `Date: ${formatGameDate(game!.game_date)}\n`;
    msg += `Start Time: ${formatTime12h(game!.game_time)} (Duration: ${duration} mins)\n`;
    msg += `Reporting Time: ${getReportingTime(game!.game_time)}\n`;
    msg += `Per Person Cost: ${formatMoney(perPerson.toFixed(0), currency)}\n\n`;

    msg += `Confirmed:\n------------\n`;
    game!.selected_players.forEach((p, i) => {
      const paidMark = p.payment_confirmed === 1 ? ' \u2705' : '';
      msg += `${i + 1}. ${formatPlayerDisplay(p.name, p.phone, undefined, p.display_name)}${p.position && p.position !== 'Anywhere' ? ` (${p.position})` : ''}${paidMark}\n`;
    });

    if (game!.waiting_list.length > 0) {
      msg += `\nWaiting List:\n-------------\n`;
      game!.waiting_list.forEach((p, i) => {
        msg += `${i + 1}. ${formatPlayerDisplay(p.name, p.phone, undefined, p.display_name)}${p.position && p.position !== 'Anywhere' ? ` (${p.position})` : ''}\n`;
      });
    }

    return msg + shareFooter(isPreGame ? 'Tap to join' : undefined);
  };

  const shareFooter = (label = 'Open in Elite Turf Booking') =>
    `\n${game!.game_code ? `Game Ref: ${game!.game_code}\n` : ''}${label}: ${inviteUrl(user?.id, game!.id)}`;

  const generateSummaryMsg = () => {
    const g = game!;
    let msg = `${g.status === 'cancelled' ? 'Game Cancelled' : 'Game Summary'}\n`;
    msg += `Ground: ${g.ground_name}${g.title ? ` (${g.title})` : ''}\n`;
    msg += `Date: ${formatGameDate(g.game_date)}, ${formatTime12h(g.game_time)}\n`;
    if (g.game_score) msg += `\nFinal Score: ${g.game_score.team_a_name} ${g.game_score.team_a_score} - ${g.game_score.team_b_score} ${g.game_score.team_b_name}\n`;
    if (g.goal_scorers?.length) msg += `Scorers: ${g.goal_scorers.map(sc => `${sc.display_name || sc.name} (${sc.goals})`).join(', ')}\n`;
    if (g.status !== 'cancelled' && g.selected_players.length) {
      msg += `\nPlayed (${g.selected_players.length}):\n`;
      g.selected_players.forEach((pl, i) => { msg += `${i + 1}. ${formatPlayerDisplay(pl.name, pl.phone, undefined, pl.display_name)}\n`; });
    }
    return msg + shareFooter();
  };

  const generateRemindMsg = () => {
    const g = game!;
    const per = g.per_person_amount ?? g.cost_per_person;
    const byUser = new Map((g.payment_details || []).map(pd => [pd.user_id, pd]));
    let msg = `Payment Reminder\n`;
    msg += `Ground: ${g.ground_name}${g.title ? ` (${g.title})` : ''}\n`;
    msg += `Date: ${formatGameDate(g.game_date)}, ${formatTime12h(g.game_time)}\n`;
    msg += `Per Person: ${formatMoney(per.toFixed(0), currency)}\n\n`;
    let paid = 0;
    let due = 0;
    g.selected_players.forEach((pl, i) => {
      const pd = byUser.get(pl.user_id);
      const pending = pd ? Math.max(0, Math.ceil(pd.pending - 0.001)) : 0;
      const isPaid = !!pd && pending === 0;
      if (isPaid) paid += 1;
      due += pending;
      const name = formatPlayerDisplay(pl.name, pl.phone, undefined, pl.display_name);
      msg += `${i + 1}. ${isPaid ? '\u2705' : '\u2B1C'} ${name} - ${isPaid ? 'Paid' : `Due ${formatMoney(pending.toFixed(0), currency)}`}\n`;
    });
    msg += `\nPaid: ${paid}/${g.selected_players.length} | Pending: ${formatMoney(due.toFixed(0), currency)}\n`;
    if (g.receiver) msg += `\nPay to: ${g.receiver.nick_name}\n${g.receiver.methods.map(m => m.value).join('\n')}\n`;
    else if (g.payee) msg += `\nPay to: ${g.payee.name} (${formatPhone(g.payee.phone)})\n`;
    return msg + shareFooter();
  };

  const getTeamPlayers = (teamId: number) => game!.selected_players.filter(p => p.team_id === teamId);
  const getUnassignedPlayers = () => game!.selected_players.filter(p => !p.team_id);

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-gray-500">Loading...</div>
      </div>
    );
  }

  if (!game) {
    return (
      <div className="min-h-screen bg-gray-50 p-4">
        <Button variant="ghost" onClick={onBack}><ArrowLeft size={16} className="mr-1" /> Back</Button>
        <p className="text-center text-gray-500 mt-8">Game not found</p>
      </div>
    );
  }

  const matchesAddSearch = (u: UserItem) => {
    if (userListDenied) return true;
    const q = addPlayerSearch.toLowerCase();
    return `${u.name} ${u.display_name ?? ''}`.toLowerCase().includes(q) || u.phone.includes(q);
  };
  const availableForNomination = (userListDenied ? searchedUsers : allUsers).filter(
    u => !game.selected_players.some(p => p.user_id === u.id) &&
      !game.waiting_list.some(p => p.user_id === u.id)
  );


  const paymentByUser = new Map((game.payment_details || []).map(p => [p.user_id, p]));
  const myProofPending = !!user && paymentByUser.get(user.id)?.proof_status === 'pending';
  const hasPaid = (uid?: number) => uid != null && (paymentByUser.get(uid)?.paid_amount || 0) > 0;
  const paidIds = new Set((game.payment_details || []).filter(p => (p.paid_amount || 0) > 0).map(p => p.user_id));
  const iPaid = hasPaid(user?.id);
  const unpaidPlayers = (game.payment_details || []).filter(pd => pd.pending > 0);
  const isPreGame = game.status !== 'completed' && game.status !== 'cancelled' && !game.is_archived;
  const shareKind: 'invite' | 'payment' | 'summary' = isPreGame ? 'invite'
    : game.status === 'completed' && unpaidPlayers.length > 0 ? 'payment' : 'summary';
  const totalReceived = (game.payment_details || []).reduce((sum, p) => sum + (p.paid_amount || 0), 0);
  const perPerson = game.per_person_amount ?? game.cost_per_person;

  // Game times are in the ground's local time; check on the device too, since the server clock may be UTC.
  const gameIsOver = !!game.is_past ||
    Date.now() >= new Date(`${game.game_date}T${game.game_time}`).getTime() + (game.duration_minutes || 90) * 60000;
  const removableStage = ['draft', 'voting_open', 'in_progress'].includes(game.status) && !gameIsOver && !isReadOnly;
  // Payment Details (who paid, Mark as Paid) is for moderators, admins and the payment receiver only.
  const canPayDetails = isModerator || isAdmin || !!game.is_receiver;
  const payDetails = showPaymentDetails && canPayDetails;
  const potdWinnerId = game.potd_player_id ?? game.player_of_the_day?.player_id
    ?? (potdResults[0] && potdResults[0].points > 0 && !potdVotingOpen ? potdResults[0].player_id : null);
  const canRemove = (p: Player) => isModerator || isAdmin || p.user_id === user?.id || p.nominated_by === user?.id;
  const removePlayer = async (p: Player) => {
    if (p.user_id === user?.id) { handleQuitClick(); return; }
    const name = p.display_name || p.name.split(' ')[0];
    if (await appConfirm(`Are you sure you want to remove ${name}'s name?`)) {
      handleAction('remove', () => api.removePlayer(game.id, p.user_id));
    }
  };  const payOnlineAvailable = game.payment_collection === 'app' && !!game.online_payment_ready;
  const myPendingAmount = (game.payment_details || []).find(d => d.user_id === user?.id)?.pending ?? game.cost_per_person;
  const gameFees: FeeSettings = {
    fee_percent: game.payment_surcharge_percent,
    gst_percent: game.payment_gst_percent ?? 0,
    commission_percent: game.payment_commission_percent ?? 0,
    app_fee_gst_percent: game.payment_app_fee_gst_percent ?? 0,
  };
  const myFeeBreakdown = computeFeeBreakdown(myPendingAmount, gameFees);
  const myAwaitingFees = computeFeeBreakdown(myAwaiting?.due ?? perPerson, gameFees);
  const myPayment = (game.payment_details || []).find(d => d.user_id === user?.id);
  const myPaidSoFar = myPayment?.paid_amount || 0;
  const dueAmount = (n: number) => (game.payment_collection === 'app' ? computeFeeBreakdown(n, gameFees).total : Math.ceil(n - 0.001));
  const totalOutstanding = game.payment_details?.length
    ? game.payment_details.reduce((sum, p) => sum + p.amount, 0)
    : perPerson * game.selected_players.length;
  const pendingAmount = (game.payment_details || []).reduce((sum, p) => sum + (p.pending > 0 ? Math.ceil(p.pending - 0.001) : 0), 0);
  const excessAmount = (game.payment_details || []).reduce((sum, p) => sum + ((p.excess || 0) > 0 ? Math.ceil((p.excess || 0) - 0.001) : 0), 0);
  const allParticipants = [...game.selected_players, ...game.waiting_list];
  const playedParticipants = pendingPlayedUserIds
    ? allParticipants.filter(p => pendingPlayedUserIds.includes(p.user_id))
    : game.selected_players;

  const canEditGame = (isModerator || isAdmin) && game.status !== 'cancelled';
  const canNudge = (p: Player) => !!p.tentative && (isModerator || isAdmin) && p.user_id !== user?.id && !gameIsOver && !isReadOnly &&
    ['draft', 'voting_open', 'in_progress'].includes(game.status);
  const nudgeButton = (p: Player) => canNudge(p) && (
    <button type="button" data-testid="nudge-tentative" disabled={actionLoading === `nudge-${p.user_id}`}
      onClick={() => handleAction(`nudge-${p.user_id}`, () => api.nudgeTentative(game.id, p.user_id))}
      className="ml-1 align-middle text-[10px] px-1.5 py-0.5 rounded border border-amber-400 text-amber-700 hover:bg-amber-50">
      {p.tentative_nudged_at ? 'Nudged \u2713' : 'Nudge'}
    </button>
  );
  const canCloneGame = (isAdmin || isModerator) && !isReadOnly && !!onOpenGame
    && (game.status === 'completed' || game.status === 'cancelled' || game.is_archived);
  const cloneDateLabel = (() => {
    const d = new Date(`${game.game_date}T00:00`);
    const now = new Date();
    do d.setDate(d.getDate() + 7);
    while (new Date(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${game.game_time || '23:59'}`) <= now);
    return d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' });
  })();
  const canDeleteGame = game.status === 'draft' ? (isAdmin || game.created_by === user?.id) : game.is_archived ? isAdmin : (isAdmin || isModerator);
  const canHideGame = (isAdmin || isModerator) && game.status !== 'draft';
  const reveal = (id: string) => setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
  const openEditGame = () => {
    setEditPayeeUserId(game.payee ? String(game.payee.id) : '');
                setEditReceiverId(game.receiver ? String(game.receiver.id) : '0');
                setEditQuitPenalty(String(game.quit_penalty_hours || 0));
                setEditPaymentMode(game.payment_timing === 'before' ? 'prepaid' : 'postpaid');
                setEditPaymentCollection(game.payment_collection || 'offline');
                setEditGroundCost(String(game.ground_cost));
                setEditNoteBefore(game.note_before_players || '');
                setEditNoteAfter(game.note_after_players || '');
    setShowEditGame(true);
    reveal('edit-game');
  };
  const openDeleteGame = () => { setShowDeleteConfirm(true); reveal('delete-game'); };
  const completedAgo = () => {
    const end = new Date(`${game.game_date}T${game.game_time}`).getTime() + (game.duration_minutes || 90) * 60000;
    const d = Math.floor((Date.now() - end) / 86400000);
    return d <= 0 ? 'today' : `${d}d ago`;
  };
  const guardCompleted = (what: 'edit' | 'delete') => {
    if (game.status === 'completed') setConfirmCompleted(what);
    else if (what === 'edit') openEditGame();
    else if (game.status === 'draft') handleDelete();
    else openDeleteGame();
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-green-600 text-white">
        <div className="max-w-lg mx-auto px-4 py-3">
          <div className="flex items-center mb-2">
            <button onClick={onBack} className="flex items-center gap-1 text-sm hover:underline">
              <ArrowLeft size={16} /> Back to Games
            </button>
            <div className="ml-auto flex items-center gap-1">
              {canEditGame && (
                <button type="button" onClick={() => guardCompleted('edit')} aria-label="Edit game" title="Edit game" data-testid="hdr-edit"
                  className="p-1.5 rounded-md hover:bg-white/20"><Pencil size={18} /></button>
              )}
              {canCloneGame && (
                <button type="button" onClick={() => setCloneOpen(true)} aria-label="Clone game" title="Clone game" data-testid="hdr-clone"
                  className="p-1.5 rounded-md hover:bg-white/20"><Copy size={18} /></button>
              )}
              {canHideGame && (
                <button type="button" data-testid="hdr-hide"
                  aria-label={game.hidden_from_players ? 'Show game to players' : 'Hide game from players'}
                  title={game.hidden_from_players ? 'Hidden from players. Tap to show it again' : 'Hide from players'}
                  disabled={actionLoading === 'hide'}
                  onClick={async () => (game.hidden_from_players || await appConfirm('Hide this game from players? Moderators and Admins will still see it.')) &&
                    handleAction('hide', () => api.setGameHidden(game.id, !game.hidden_from_players))}
                  className={`p-1.5 rounded-md hover:bg-white/20 ${game.hidden_from_players ? 'bg-white/25' : ''}`}>
                  {game.hidden_from_players ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              )}
              {canDeleteGame && (
                <button type="button" onClick={() => guardCompleted('delete')} aria-label="Delete game" title="Delete game" data-testid="hdr-delete"
                  className="p-1.5 rounded-md hover:bg-white/20"><Trash2 size={18} /></button>
              )}
            </div>
          </div>
          <Dialog open={cloneOpen} onOpenChange={setCloneOpen}>
            <DialogContent className="max-w-sm" data-testid="clone-confirm">
              <DialogHeader><DialogTitle className="flex items-center gap-2"><Copy size={16} className="text-green-600" /> Clone game</DialogTitle></DialogHeader>
              <p className="text-sm text-gray-600">
                This game will be cloned for {cloneDateLabel} at the same time, with the same set of players. Are you sure?
              </p>
              <div className="flex gap-2 justify-end">
                <Button variant="outline" onClick={() => setCloneOpen(false)}>No</Button>
                <Button className="bg-green-600 hover:bg-green-700" disabled={cloning} data-testid="clone-yes"
                  onClick={async () => {
                    setCloning(true);
                    try {
                      const g: { id: number } = await api.cloneGame(game.id);
                      setCloneOpen(false);
                      onOpenGame?.(g.id);
                    } catch (e) {
                      notify(e instanceof Error ? e.message : 'Could not clone the game');
                    } finally {
                      setCloning(false);
                    }
                  }}>
                  {cloning ? 'Cloning...' : 'Yes, clone'}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
          <Dialog open={!!confirmCompleted} onOpenChange={o => !o && setConfirmCompleted(null)}>
            <DialogContent className="max-w-sm" data-testid="completed-confirm">
              <DialogHeader><DialogTitle className="flex items-center gap-2"><AlertTriangle size={16} className="text-orange-500" /> Game already completed</DialogTitle></DialogHeader>
              <p className="text-sm text-gray-600">This game was completed {completedAgo()}. Do you want to {confirmCompleted === 'delete' ? 'delete' : 'modify'} it?</p>
              <div className="flex gap-2 justify-end">
                <Button variant="outline" onClick={() => setConfirmCompleted(null)}>No</Button>
                <Button className={confirmCompleted === 'delete' ? 'bg-red-700 hover:bg-red-800' : 'bg-green-600 hover:bg-green-700'}
                  onClick={() => { const w = confirmCompleted; setConfirmCompleted(null); if (w === 'delete') openDeleteGame(); else openEditGame(); }}>
                  Yes, {confirmCompleted === 'delete' ? 'delete' : 'modify'}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
          <div className="flex items-center gap-3">
            <SportTile sport={game.sport_type} className="w-12 h-12 ring-2 ring-white/60" />
            <div>
              <h1 className="text-xl font-bold">{game.ground_name}</h1>
              {game.title && <p className="text-sm font-medium text-white/90">{game.title}</p>}
              {game.game_code && <p className="text-xs font-mono text-white/70">{game.game_code}</p>}
              <div className="flex gap-2 mt-1 hide-when-compact">
                {(!game.is_archived || ['completed', 'cancelled'].includes(game.status)) && (
                  <Badge className={`${statusColor(game.status)} mt-1`}>{statusLabel(game.status)}</Badge>
                )}
                {game.is_archived && <ArchivedIcon className="mt-1" />}
                {timeToGame(game) && (
                  <span className="mt-1 self-center text-[10px] font-medium tabular-nums text-white/80" data-testid="time-to-game">{timeToGame(game)}</span>
                )}
                {game.hidden_from_players && (
                  <Badge className="mt-1 bg-gray-700 text-white gap-1" data-testid="hidden-badge" title="Only moderators and Admins can see this game">
                    <EyeOff size={12} /> Hidden
                  </Badge>
                )}
                <a href={game.ground_map_url || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(game.ground_name)}`}
                  target="_blank" rel="noreferrer" data-testid="maps-link" aria-label="Open ground location in Google Maps" title="Open in Google Maps"
                  className="mt-1 inline-flex items-center justify-center w-7 h-7 rounded-md bg-white shadow-sm hover:scale-105 transition-transform">
                  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                    <path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7Z" fill="#EA4335" />
                    <circle cx="12" cy="9" r="2.6" fill="#fff" />
                  </svg>
                </a>
              </div>
            </div>
          </div>
        </div>
      </header>

      <div className="max-w-lg mx-auto px-4 py-4 space-y-4">
        {error && <div className="bg-red-50 text-red-600 p-3 rounded-md text-sm">{error}</div>}
        {game.status === 'cancelled' && game.cancel_reason && (
          <div className="bg-red-50 border border-red-200 text-red-700 p-3 rounded-md text-sm" data-testid="cancel-reason">
            <span className="font-semibold">Cancelled:</span> {game.cancel_reason}
          </div>
        )}
        {game.status !== 'cancelled' && !myAwaiting && (isSelectedPlayer || game.waiting_list.some(p => p.user_id === user?.id)) && (
          <div className="flex items-center justify-between gap-2 text-sm font-medium" data-testid="my-status-line">
            <span className={isSelectedPlayer ? 'text-green-700' : 'text-orange-700'}>
              {game.status === 'completed'
                ? (isSelectedPlayer ? 'You played it.' : 'You stayed on the waiting list')
                : (isSelectedPlayer ? 'You are playing' : `You're on the waiting list (#${game.waiting_list.findIndex(p => p.user_id === user?.id) + 1})`)}
              {myTentative && ' (tentative)'}
            </span>
            <div className="ml-auto flex items-center gap-2">
              {['draft', 'voting_open', 'in_progress'].includes(game.status) && !gameIsOver && !isReadOnly && (
                <Button size="sm" variant="outline" className="h-7 px-3 text-xs border-red-300 text-red-600 hover:bg-red-50"
                  onClick={handleQuitClick} disabled={actionLoading === 'quit' || iPaid} data-testid="unjoin"
                  title={iPaid ? "You've already paid, so you can't unjoin" : undefined}>
                  {actionLoading === 'quit' ? 'Leaving...' : iPaid ? 'Paid – can’t unjoin' : 'Unjoin'}
                </Button>
              )}
              {(canModTent || (!myTentative && isSelectedPlayer)) && ['draft', 'voting_open', 'in_progress'].includes(game.status) && !gameIsOver && !isReadOnly && (
                <Button size="sm" variant="outline" className="h-7 px-3 text-xs border-amber-400 text-amber-700 hover:bg-amber-50"
                  disabled={actionLoading === 'mark-tent'} data-testid="mark-tentative" onClick={() => canModTent ? setModTentOpen(true) : setMarkTentOpen(true)}>
                  Mark Tentative
                </Button>
              )}
              {myTentative && !gameIsOver && !isReadOnly && (
                <Button size="sm" variant="outline" className="h-7 px-3 text-xs border-amber-400 text-amber-700 hover:bg-amber-50"
                  disabled={actionLoading === 'confirm-avail'} data-testid="confirm-playing"
                  onClick={() => handleAction('confirm-avail', () => api.confirmAvailability(game.id))}>
                  I'm playing
                </Button>
              )}
            </div>
          </div>
        )}

        {canModTent && !isPlayerInGame && ['draft', 'voting_open', 'in_progress'].includes(game.status) && !gameIsOver && !isReadOnly && (
          <div className="flex justify-end" data-testid="mod-tent-line">
            <Button size="sm" variant="outline" className="h-7 px-3 text-xs border-amber-400 text-amber-700 hover:bg-amber-50"
              data-testid="mark-tentative" onClick={() => setModTentOpen(true)}>
              Mark Tentative
            </Button>
          </div>
        )}

        {myPlayerRecord && !myPlayerRecord.is_guest && guestLimit > 0 && ['voting_open', 'in_progress'].includes(game.status) && !gameIsOver && !isReadOnly && (
          <div className="space-y-1.5" data-testid="guests-line">
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="text-gray-700">
                {myGuests.length === 0 ? 'Bringing someone?' : `Your guests: ${myGuests.length} of ${guestLimit} (you pay for them)`}
              </span>
              {myGuests.length < guestLimit && !guestOpen && (
                <Button size="sm" variant="outline" className="h-7 px-3 text-xs border-purple-300 text-purple-700 hover:bg-purple-50"
                  data-testid="add-guest" onClick={() => { setGuestName(''); setGuestOpen(true); }}>
                  <Plus size={12} className="mr-1" />Add guest
                </Button>
              )}
            </div>
            {guestOpen && (
              <div className="flex items-center gap-2" data-testid="add-guest-form">
                <Input className="h-8 text-sm" placeholder="Guest's name (optional)" maxLength={40} value={guestName}
                  onChange={e => setGuestName(e.target.value)} data-testid="guest-name" />
                <Button size="sm" className="h-8 px-3 text-xs bg-purple-600 hover:bg-purple-700" disabled={actionLoading === 'guest'}
                  data-testid="save-guest"
                  onClick={() => handleAction('guest', async () => { await api.addGuest(game.id, guestName.trim()); setGuestOpen(false); })}>
                  {actionLoading === 'guest' ? 'Adding...' : `Add +${myGuests.length + 1}`}
                </Button>
                <Button size="sm" variant="ghost" className="h-8 px-2" aria-label="Cancel" onClick={() => setGuestOpen(false)}><X size={14} /></Button>
              </div>
            )}
          </div>
        )}

        {game.status === 'voting_open' && !gameIsOver && !isReadOnly && !isPlayerInGame && !myAwaiting && (
          <div className="flex items-center justify-between gap-2 text-sm font-medium" data-testid="join-line">
            <span className="text-gray-700">You haven't joined yet</span>
            <Button size="sm" className="h-7 px-4 text-xs bg-green-600 hover:bg-green-700" data-testid="join"
              disabled={actionLoading === 'vote'}
              onClick={() => { setJoinTentative(false); setShowJoinConfirm(true); }}>
              {actionLoading === 'vote' ? 'Joining...' : 'Join'}
            </Button>
          </div>
        )}
        {showJoinConfirm && game.status === 'voting_open' && !isPlayerInGame && (
          <Card className="border-green-300 bg-green-50" data-testid="join-confirm">
            <CardContent className="p-4">
              <h4 className="font-semibold text-green-800 mb-2">Join {game.title}?</h4>
              {(
              <label className="flex items-start gap-2 text-sm text-gray-700 mb-3">
                <input type="checkbox" className="mt-0.5 accent-amber-500" checked={joinTentative}
                  onChange={e => setJoinTentative(e.target.checked)} data-testid="join-tentative" />
                <span>
                  <span className="font-medium">Tentative</span> <TentativeBadge />
                  {joinTentative && (
                    <span className="block text-xs text-gray-500" data-testid="tentative-note">
                      You are joining tentatively.
                      {(game.late_quit_hours ?? 0) > 0 && ` You still pay for the game if you decide to quit just ${game.late_quit_hours} hours before start the game and no one is in queue to take your place`}
                    </span>
                  )}
                </span>
              </label>
              )}
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => setShowJoinConfirm(false)}>Cancel</Button>
                <Button size="sm" className="bg-green-600 hover:bg-green-700" data-testid="join-yes"
                  disabled={actionLoading === 'vote'}
              onClick={async () => {
                setActionLoading('vote');
                setError('');
                try {
                  const result = await api.voteJoin(game.id, 'Anywhere', joinTentative);
                  setShowJoinConfirm(false);
                  if (result.is_first_time_on_ground) {
                    setFirstTimeAlert('This is your first time on this ground. Even though this is a PostPaid game, please pay in advance as a deposit.');
                  }
                  await loadGame();
                } catch (err: unknown) {
                  setError(err instanceof Error ? err.message : 'Action failed');
                } finally {
                  setActionLoading('');
                }
              }}>
                  {actionLoading === 'vote' ? 'Joining...' : 'Yes, join'}
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Game Score Display - for completed soccer games */}
        {game.status === 'completed' && game.game_score && (
          <Card className="border-green-200 bg-gradient-to-br from-green-50 to-emerald-50">
            <CardContent className="p-4">
              <button type="button" onClick={() => setScoreOpen(o => !o)} data-testid="score-toggle"
                className="w-full font-semibold text-green-800 mb-3 flex items-center gap-2">
                <Trophy size={16} /> Final Score
                <ChevronDown size={16} className={`ml-auto transition-transform ${scoreOpen ? 'rotate-180' : ''}`} />
              </button>
              <div className="flex items-center justify-center gap-4 mb-3">
                <div className="text-center">
                  <p className="text-sm font-medium text-green-700">{game.game_score.team_a_name}</p>
                  <p className="text-3xl font-bold text-green-800">{game.game_score.team_a_score}</p>
                </div>
                <span className="text-2xl font-bold text-green-400">-</span>
                <div className="text-center">
                  <p className="text-sm font-medium text-green-700">{game.game_score.team_b_name}</p>
                  <p className="text-3xl font-bold text-green-800">{game.game_score.team_b_score}</p>
                </div>
              </div>
              {scoreOpen && game.goal_scorers.length > 0 && (
                <div className="border-t border-green-200 pt-2 mt-2" data-testid="score-details">
                  <p className="text-xs font-semibold text-green-700 mb-1">Goal Scorers:</p>
                  <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,auto)] gap-x-3 gap-y-1.5 text-sm items-start">
                    {game.goal_scorers.map(s => (
                      <Fragment key={s.user_id}>
                        <span className="text-green-800 truncate">{s.display_name || s.name}</span>
                        <span className="font-semibold text-green-700 whitespace-nowrap">
                          {s.goals} {s.goals === 1 ? 'goal' : 'goals'}
                          {s.own_goals > 0 && <span className="text-red-600 ml-1">({s.own_goals} own)</span>}
                        </span>
                        <span className="text-[11px] text-green-600 leading-5">
                          {[...(s.goal_times || []).map(formatGoalTime), ...(s.own_goal_times || []).map(t => `${formatGoalTime(t)} (own)`)].join(', ')}
                        </span>
                      </Fragment>
                    ))}
                  </div>
                </div>
              )}
              {scoreOpen && (isAdmin || isModerator) && game.status === 'completed' && (
                <Button
                  variant="outline"
                  className="w-full mt-3 border-green-700 text-green-700 hover:bg-green-50"
                  onClick={() => setShowEditResultDialog(true)}
                >
                  <Pencil size={16} className="mr-2" /> Edit Game Result
                </Button>
              )}
            </CardContent>
          </Card>
        )}

        {(isAdmin || isModerator) && game.status === 'completed' && !game.game_score && (
          <Button variant="outline" className="w-full border-green-700 text-green-700 hover:bg-green-50"
            data-testid="edit-who-played" onClick={() => setShowEditResultDialog(true)}>
            <Pencil size={16} className="mr-2" /> Edit who played
          </Button>
        )}

        {firstTimeAlert && (
          <Card className="border-orange-300 bg-orange-50">
            <CardContent className="p-4">
              <h4 className="font-semibold text-orange-800 mb-2 flex items-center gap-2">
                <AlertTriangle size={16} /> First Time on This Ground
              </h4>
              <p className="text-sm text-orange-700 mb-3">{firstTimeAlert}</p>
              <div className="flex gap-2">
                <Button size="sm" className="bg-orange-600 hover:bg-orange-700" onClick={() => setFirstTimeAlert(null)}>
                  <CreditCard size={14} className="mr-1" /> Understood, I will pay
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {lateQuitWarning && (
          <div className="fixed inset-0 z-[100] bg-black/50 flex items-center justify-center p-4" onClick={() => setLateQuitWarning('')}>
          <Card className={`w-full max-w-sm ${lateQuitWarning === 'wl' ? 'border-amber-300 bg-amber-50' : 'border-red-300 bg-red-50'}`} data-testid="late-quit-warning" onClick={e => e.stopPropagation()}>
            <CardContent className="p-4">
              <h4 className={`font-semibold mb-2 flex items-center gap-2 ${lateQuitWarning === 'wl' ? 'text-amber-800' : 'text-red-800'}`}>
                <AlertTriangle size={16} /> {lateQuitWarning === 'wl' ? 'Quitting late' : "You can't quit now"}
              </h4>
              {lateQuitWarning === 'wl' ? (
                <>
                  <p className="text-sm text-amber-800 mb-3">
                    You are quitting at short notice (less than {game.late_quit_hours} hours before the game).
                    Please tell <strong>{otherWaiting.length ? otherWaiting.slice(0, Math.max(1, freedPlaces)).map(p => formatPlayerDisplay(p.name, p.phone, undefined, p.display_name)).join(', ') : 'the first player on the waiting list'}</strong> from
                    the waiting list that {freedPlaces > 1 ? 'they are' : 'he is'} now playing in your place.
                  </p>
                  {myGuests.length > 0 && (
                    <p className="text-sm text-amber-900 font-medium mb-3" data-testid="quit-guests-warning">
                      Your {myGuests.length === 1 ? 'guest' : `${myGuests.length} guests`} ({guestNames}) will be removed too.
                    </p>
                  )}
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => setLateQuitWarning('')}>Cancel</Button>
                    <Button size="sm" className="bg-red-600 hover:bg-red-700" data-testid="late-quit-anyway"
                      onClick={() => { setLateQuitWarning(''); confirmQuit(); }}>Quit anyway</Button>
                  </div>
                </>
              ) : (
                <>
                  {myGuests.length > 0 ? (
                    <p className="text-sm text-red-700 mb-3" data-testid="quit-guests-blocked">
                      It's short notice (less than {game.late_quit_hours} hours before the game). Quitting also removes
                      your {myGuests.length === 1 ? 'guest' : `${myGuests.length} guests`} ({guestNames}), which frees {freedPlaces} confirmed
                      place{freedPlaces > 1 ? 's' : ''}, but only {otherWaiting.length} {otherWaiting.length === 1 ? 'person is' : 'people are'} on
                      the waiting list to take them. So you can't quit, and you still pay for yourself and your guests.
                    </p>
                  ) : (
                    <p className="text-sm text-red-700 mb-3">
                      It's short notice (less than {game.late_quit_hours} hours before the game) and no one is on the
                      waiting list to take your place, so you can't quit and you still pay for this game.
                    </p>
                  )}
                  <Button size="sm" variant="outline" onClick={() => setLateQuitWarning('')}>OK</Button>
                </>
              )}
            </CardContent>
          </Card>
          </div>
        )}

        {showQuitConfirm && (
          <div className="fixed inset-0 z-[100] bg-black/50 flex items-center justify-center p-4" onClick={() => setShowQuitConfirm(false)}>
          <Card className="border-red-300 bg-red-50 w-full max-w-sm" data-testid="leave-dialog" role="dialog" aria-modal="true" onClick={e => e.stopPropagation()}>
            <CardContent className="p-4">
              <h4 className="font-semibold text-red-800 mb-2 flex items-center gap-2">
                <AlertTriangle size={16} /> Leave game?
              </h4>
              <p className="text-sm text-gray-800 mb-2" data-testid="leave-game-info">
                <strong>{game.title || game.ground_name}</strong><br />
                {formatGameDate(game.game_date)} at {formatTime12h(game.game_time)}
              </p>
              {(() => {
                const h = (new Date(`${game.game_date}T${game.game_time || '00:00'}:00+05:30`).getTime() - Date.now()) / 3600000;
                return h > 0 && h < 2 ? (
                  <p className="text-sm text-red-800 font-semibold mb-2" data-testid="leave-late-warning">
                    The game starts in less than 2 hours. Leaving this late makes it hard for the team to find a replacement.
                  </p>
                ) : null;
              })()}
              {quitPenaltyInfo?.must_pay ? (
                <div>
                  <p className="text-sm text-red-700 mb-2">
                    The game starts in <strong>{quitPenaltyInfo.hours_until_game?.toFixed(1)} hours</strong>.
                    The quit penalty window is <strong>{quitPenaltyInfo.quit_penalty_hours} hours</strong> before the game.
                  </p>
                  <p className="text-sm text-red-700 font-semibold mb-3">
                    You will still need to pay {formatMoney(game.cost_per_person, currency)} even if you quit now.
                  </p>
                </div>
              ) : null}
              {myGuests.length > 0 && (
                <p className="text-sm text-red-800 font-semibold mb-2" data-testid="quit-guests-warning">
                  Your {myGuests.length === 1 ? 'guest' : `${myGuests.length} guests`} ({guestNames}) will be removed from the game too.
                </p>
              )}
              <p className="text-sm text-red-700 font-medium mb-3" data-testid="quit-warning">
                If you rejoin later, you go to the end of the queue.
              </p>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => setShowQuitConfirm(false)}>Cancel</Button>
                <Button size="sm" className="bg-red-600 hover:bg-red-700" onClick={confirmQuit} data-testid="leave-confirm">
                  {quitPenaltyInfo?.must_pay ? 'Leave game (you still pay)' : 'Leave game'}
                </Button>
              </div>
            </CardContent>
          </Card>
          </div>
        )}

        <Card>
          <CardContent className="p-4 space-y-1.5">
            {game.pitch_format && (
              <div className="flex items-center gap-2 text-gray-600"><MapPin size={16} /> <span>{pitchLabel(game.pitch_format, game.pitch_number)}</span></div>
            )}
            {(isModerator || isAdmin) && game.status !== 'completed' && game.status !== 'cancelled' && !game.is_archived && new Date(`${game.game_date}T${game.game_time || '23:59'}`) > new Date() && (
              <div className={`text-xs rounded px-2 py-1 ${game.ground_confirmed ? 'bg-green-50 text-green-700' : 'bg-amber-50 text-amber-800'}`}>
                {game.ground_confirmed
                  ? `Ground confirmed by Ground Manager${game.moderator_group_name ? ` · ${game.moderator_group_name}` : ''}`
                  : 'No confirmation from the Ground Manager for this ground and time yet'}
              </div>
            )}
            <div className="flex items-center gap-2 text-gray-600"><Clock size={16} /> <span>{formatGameDate(game.game_date)} at {formatTime12h(game.game_time)}</span></div>
            {game.duration_minutes > 0 && (
              <div className="flex items-center gap-2 text-gray-600"><Clock size={16} /> <span>Duration: {game.duration_minutes} minutes</span></div>
            )}
            <div className="flex items-center gap-2 text-gray-600"><Users size={16} /> <span>Max {game.max_players} players</span></div>
            <div className="flex items-center gap-2 text-gray-600">
              <CurrencyIcon currency={currency} size={16} />
              <span>
                {(isModerator || isAdmin || isGroundManagement) ? `Ground fee ${formatMoney((game.base_ground_cost || game.ground_cost).toFixed(0), currency)} / ` : 'Fee '}{formatMoney(perPerson.toFixed(0), currency)} per person ({game.payment_timing === 'before' ? 'PrePaid' : 'PostPaid'})
              </span>
              {game.fee_breakdown && (
                <button type="button" aria-label="Show cost breakdown" onClick={() => setShowCostBreakdown(v => !v)} className="text-gray-500">
                  <Info size={14} />
                </button>
              )}
            </div>
            {game.fee_breakdown && showCostBreakdown && (
              <div className="ml-6"><FeeBreakdownTable breakdown={game.fee_breakdown} fees={gameFees} currency={currency} /></div>
            )}
            {game.quit_penalty_hours > 0 && game.show_quit_penalty && (
              <div className="flex items-center gap-2 text-orange-600">
                <AlertTriangle size={16} /> <span>Quit penalty: Must pay if quitting within {game.quit_penalty_hours}h of game</span>
              </div>
            )}
            {game.receiver ? (
              <div className="flex items-center gap-2 text-gray-600"><Wallet size={16} /><PayTo receiver={game.receiver} /></div>
            ) : game.payee && (
              <div className="flex items-center gap-2 text-gray-600">
                <Phone size={16} />
                <span>Payment Receiver: {game.payee.name} ({formatPhone(game.payee.phone)})</span>
                <button
                  type="button"
                  onClick={() => navigator.clipboard.writeText(game.payee!.phone)}
                  className="text-gray-400 hover:text-green-600"
                  title="Copy phone number"
                >
                  <Copy size={14} />
                </button>
              </div>
            )}
          </CardContent>
        </Card>

        <div className="space-y-2">
          {(isModerator || isAdmin) && game.status === 'draft' && !gameIsOver && !game.is_archived && (
            <div className="space-y-2" data-testid="draft-next-step">
              <div className="bg-green-50 border border-green-200 text-green-800 p-3 rounded-md text-sm">
                Game saved as a draft. Tap <span className="font-semibold">Open for Nomination</span> to let players join, or the pencil icon to change settings.
              </div>
              <Button className="w-full bg-green-600 hover:bg-green-700" data-testid="open-voting"
                onClick={() => handleAction('open-voting', () => api.openVoting(game.id))}
                disabled={actionLoading === 'open-voting'}>
                {actionLoading === 'open-voting' ? 'Opening...' : 'Open for Nomination'}
              </Button>
            </div>
          )}

          {(isModerator || isAdmin) && game.status === 'draft' && gameIsOver && (
            <div className="space-y-2" data-testid="draft-over">
              <div className="bg-amber-50 border border-amber-200 text-amber-800 p-3 rounded-md text-sm">
                This draft was never opened for nomination and its time is over. Was it played?
              </div>
              <Button className="w-full bg-green-600 hover:bg-green-700" data-testid="confirm-played"
                disabled={!!actionLoading}
                onClick={async () => await appConfirm('Mark this game as played by the confirmed players? Their payments will open.') &&
                  handleAction('confirm-played', () => api.confirmPlayed(game.id))}>
                {actionLoading === 'confirm-played' ? 'Confirming...' : 'Confirm Game (it was played)'}
              </Button>
              <div className="grid grid-cols-2 gap-2">
                <Button variant="outline" className="border-red-300 text-red-600" data-testid="cancel-draft"
                  disabled={!!actionLoading}
                  onClick={async () => await appConfirm('Cancel this game? Players will be told it did not happen.') &&
                    handleAction('cancel-draft', () => api.cancelGame(game.id, 'Not played'))}>
                  {actionLoading === 'cancel-draft' ? 'Cancelling...' : 'Cancel Game'}
                </Button>
                {canDeleteGame && (
                  <Button variant="outline" className="border-red-300 text-red-600" data-testid="delete-draft"
                    disabled={!!actionLoading}
                    onClick={async () => await appConfirm('Delete this game permanently?') && handleDelete()}>
                    {actionLoading === 'delete' ? 'Deleting...' : 'Delete Game'}
                  </Button>
                )}
              </div>
            </div>
          )}

          {isReadOnly && game.status === 'voting_open' && (
            <Card className="border-gray-200 bg-gray-50">
              <CardContent className="p-3 text-center text-sm text-gray-500">
                You are in Read-Only mode. Switch to User role to nominate or vote.
              </CardContent>
            </Card>
          )}

          {/* Edit Game - for Admin/Moderator on non-completed games */}
          {canEditGame && showEditGame && (
            <Card id="edit-game">
              <CardContent className="p-4">
                <div className="flex items-center justify-between mb-2">
                  <h4 className="text-sm font-semibold flex items-center gap-1"><Pencil size={14} /> Edit Game Settings</h4>
                  <Button size="sm" variant="outline" onClick={() => setShowEditGame(false)}>
                    Cancel
                  </Button>
                </div>
                {showEditGame && (
                  <div className="space-y-3">
                    <ReceiverSelect groundName={game.ground_name} value={editReceiverId} onChange={setEditReceiverId} />
                    <div>
                      <Label className="text-xs text-gray-500">Ground Cost ({currency})</Label>
                      <Input type="number" min="0" step="0.01" value={editGroundCost}
                        onChange={e => setEditGroundCost(e.target.value)} />
                      {(() => {
                        const total = parseFloat(editGroundCost) || 0;
                        const played = game.selected_players.filter(p => p.played).length;
                        const players = (game.status === 'completed' && played) || game.max_players || 1;
                        if (total <= 0 || players <= 0) return null;
                        return (
                          <>
                            <p className="text-xs text-green-600 mt-1">Cost per person: {formatMoney(Math.ceil(total / players - 0.001), currency)}{game.status === 'completed' ? ` (${players} played)` : ''}</p>
                            {game.status === 'completed' && (
                              <p className="text-xs text-gray-500 mt-1">Players who already paid will see any excess or remaining amount next to their name.</p>
                            )}
                          </>
                        );
                      })()}
                    </div>
                    {game.status !== 'completed' && (
                    <>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <Label className="text-xs text-gray-500">Quit Penalty (hours before game)</Label>
                        <Input type="number" min="0" max="72" value={editQuitPenalty}
                          onChange={e => setEditQuitPenalty(e.target.value)} />
                      </div>
                      <div>
                        <Label className="text-xs text-gray-500">When to pay</Label>
                        <Select value={editPaymentMode} onValueChange={setEditPaymentMode}>
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="postpaid">After the game</SelectItem>
                            <SelectItem value="prepaid">Before the game</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div>
                      <Label className="text-xs text-gray-500">How to pay</Label>
                      <PaymentCollectionChoice value={editPaymentCollection} onChange={setEditPaymentCollection} />
                    </div>
                    {game.note_before_players && (
                    <div className="space-y-2">
                      <Label className="text-xs text-gray-500">Note before player list</Label>
                      <Textarea value={editNoteBefore} onChange={e => setEditNoteBefore(e.target.value)} rows={2} className="text-sm" />
                    </div>
                    )}
                    {game.note_after_players && (
                    <div className="space-y-2">
                      <Label className="text-xs text-gray-500">Note after player list</Label>
                      <Textarea value={editNoteAfter} onChange={e => setEditNoteAfter(e.target.value)} rows={2} className="text-sm" />
                    </div>
                    )}
                    </>
                    )}
                    <Button className="w-full bg-blue-600 hover:bg-blue-700"
                      disabled={actionLoading === 'edit-game'}
                      onClick={() => {
                        handleAction('edit-game', () => api.editGame(game.id, game.status === 'completed' ? {
                          payee_user_id: editPayeeUserId ? Number(editPayeeUserId) : undefined,
                          receiver_id: Number(editReceiverId) || 0,
                          ground_cost: editGroundCost !== '' ? parseFloat(editGroundCost) : undefined,
                        } : {
                          payee_user_id: editPayeeUserId ? Number(editPayeeUserId) : undefined,
                          receiver_id: Number(editReceiverId) || 0,
                          quit_penalty_hours: parseInt(editQuitPenalty) || 0,
                          payment_mode: editPaymentMode,
                          payment_collection: editPaymentCollection,
                          ground_cost: editGroundCost !== '' ? parseFloat(editGroundCost) : undefined,
                          note_before_players: editNoteBefore,
                          note_after_players: editNoteAfter,
                        }));
                        setShowEditGame(false);
                      }}>
                      {actionLoading === 'edit-game' ? 'Saving...' : 'Save Changes'}
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {(isModerator || isAdmin) && ['draft', 'voting_open'].includes(game.status) && !gameIsOver &&
            game.selected_players.length > 0 && game.selected_players.length < game.max_players && game.in_confirm_window && (
            <Button className="w-full bg-green-600 hover:bg-green-700 text-white" data-testid="announce-confirmed"
              disabled={!!game.confirmed_announced || actionLoading === 'announce'}
              onClick={async () => {
                if (!await appConfirm(`Tell all ${game.selected_players.length} joined players "Game is Confirmed"?`)) return;
                handleAction('announce', () => api.announceConfirmed(game.id));
              }}>
              <Check size={16} className="mr-2" />
              {game.confirmed_announced ? 'Players told: Game is Confirmed' : 'Game is Confirmed: tell all players'}
            </Button>
          )}

          {/* Cancel Game - for Moderator/Admin on active games that aren't over yet */}
          {(isModerator || isAdmin) && (game.status === 'voting_open' || game.status === 'in_progress' || game.status === 'draft') && !gameIsOver && !game.is_archived && (
            <>
              <Button variant="outline" className="w-full border-[#F5B4AE] text-danger hover:bg-[#FEECEB]" data-testid="cancel-game"
                disabled={actionLoading === 'cancel-preview' || actionLoading === 'cancel'}
                onClick={async () => {
                  setActionLoading('cancel-preview');
                  try {
                    const preview = await api.cancelGamePreview(game.id);
                    setCancelPreview(preview);
                    setCancelReason('');
                    setShowCancelPreview(true);
                  } catch (err: unknown) {
                    setError(err instanceof Error ? err.message : 'Failed to load cancel preview');
                  } finally {
                    setActionLoading('');
                  }
                }}>
                <XCircle size={16} className="mr-2" />
                {actionLoading === 'cancel-preview' ? 'Loading...' : 'Cancel Game'}
              </Button>

              {showCancelPreview && cancelPreview && (
                <Card className="border-red-300 bg-red-50">
                  <CardContent className="p-4 space-y-3">
                    <h4 className="font-semibold text-red-800 flex items-center gap-2">
                      <AlertTriangle size={16} /> Cancel Game Confirmation
                    </h4>
                    <p className="text-sm font-semibold text-red-800" data-testid="cancel-time-left">{timeToStart(game.game_date, game.game_time)}</p>
                    {(() => {
                      const full = cancelPreview.confirmed_players >= 0.8 * game.max_players;
                      const minsLeft = (new Date(`${game.game_date}T${game.game_time || '00:00'}`).getTime() - Date.now()) / 60000;
                      if (full && minsLeft > 0 && minsLeft <= 180) return (
                        <p className="text-sm font-semibold text-amber-800 bg-amber-50 border border-amber-300 rounded p-2" data-testid="cancel-advice">
                          Are you sure you want to cancel this? There are a good number of people confirmed ({cancelPreview.confirmed_players} of {game.max_players}).
                        </p>
                      );
                      if (!full) return (
                        <p className="text-sm font-semibold text-green-800 bg-green-50 border border-green-300 rounded p-2" data-testid="cancel-advice">
                          Good decision, fewer people today ({cancelPreview.confirmed_players} of {game.max_players} confirmed).
                        </p>
                      );
                      return null;
                    })()}
                    <div className="text-sm text-red-700 space-y-1">
                      <p><strong>Game:</strong> {cancelPreview.title}</p>
                      <p><strong>Ground:</strong> {cancelPreview.ground_name}</p>
                      <p><strong>Date/Time:</strong> {cancelPreview.game_date} at {cancelPreview.game_time}</p>
                      <Separator className="my-2" />
                      <p><strong>Confirmed Players:</strong> {cancelPreview.confirmed_players} of {cancelPreview.total_players} total</p>
                      <p><strong>Players who Paid:</strong> {cancelPreview.paid_players}</p>
                      {(cancelPreview.unverified_paid?.length ?? 0) > 0 ? (
                        <p className="text-amber-800 bg-amber-50 border border-amber-300 rounded p-2 font-medium" data-testid="cancel-unverified">
                          Some players have already paid ({cancelPreview.unverified_paid!.join(', ')}). Ask the Payment
                          Receiver{cancelPreview.receiver_name ? ` (${cancelPreview.receiver_name})` : ''} to verify these
                          payments first, then cancel the game.
                        </p>
                      ) : cancelPreview.refund_amount > 0 && (
                        <p className="text-red-800 font-semibold" data-testid="cancel-refund">
                          Refund {formatMoney(cancelPreview.refund_amount, currency)}: offline settlement to be done by the Payment
                          Receiver{cancelPreview.receiver_name ? ` (${cancelPreview.receiver_name})` : ''}. Game cost becomes 0 and nobody owes anything.
                        </p>
                      )}
                      <Separator className="my-2" />
                      <p className="text-xs text-red-600">
                        All players will receive a cancellation notification with game details.
                        {cancelPreview.paid_players > 0 && ' Paid players will be notified about their refund.'}
                        {' '}Users subscribed to this sport will also be notified.
                      </p>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="cancel-reason" className="text-sm text-red-800">Reason for cancelling (everyone will see this) *</Label>
                      <div className="flex flex-wrap gap-1">
                        {['Due to rain, cancelling the game', 'Ground is not available, so cancelling the game', 'Not enough players today'].map(r => (
                          <button key={r} type="button" onClick={() => setCancelReason(r)}
                            className="text-[11px] px-2 py-0.5 rounded-full border border-red-300 bg-white text-red-700 hover:bg-red-100">{r}</button>
                        ))}
                      </div>
                      <Textarea id="cancel-reason" data-testid="cancel-reason-input" rows={2} maxLength={300} value={cancelReason}
                        placeholder="e.g. Due to rain, cancelling the game" onChange={(e) => setCancelReason(e.target.value)} className="bg-white" />
                    </div>
                    <div className="flex gap-2">
                      <Button variant="outline" className="flex-1"
                        onClick={() => { setShowCancelPreview(false); setCancelPreview(null); }}>
                        Go Back
                      </Button>
                      <Button className="flex-1 bg-red-600 hover:bg-red-700 text-white"
                        disabled={actionLoading === 'cancel' || (cancelPreview.unverified_paid?.length ?? 0) > 0 || !cancelReason.trim()}
                        data-testid="confirm-cancel"
                        onClick={() => {
                          const refunds = cancelPreview.refund_amount > 0;
                          handleAction('cancel', async () => {
                            await api.cancelGame(game.id, cancelReason.trim());
                            if (refunds) notify('Game cancelled. Offline settlement to be done by the Payment Receiver.');
                          });
                          setShowCancelPreview(false);
                          setCancelPreview(null);
                        }}>
                        {actionLoading === 'cancel' ? 'Cancelling...' : 'Confirm Cancel'}
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              )}
            </>
          )}

          {/* Delete Game - archived games: Admin only; otherwise Admin/Moderator/Ground Management on upcoming draft or cancelled games */}
          {canDeleteGame && (
            <>
              {showDeleteConfirm && (
                <Card id="delete-game" className="border-red-300 bg-red-50">
                  <CardContent className="p-4 space-y-3">
                    <h4 className="font-semibold text-red-800 flex items-center gap-2">
                      <Trash2 size={16} /> Delete Game Permanently
                    </h4>
                    <p className="text-sm text-red-700">
                      This will permanently remove the game and all nominations, votes, teams, payments, and messages associated with it.
                    </p>
                    <div className="flex gap-2">
                      <Button variant="outline" className="flex-1"
                        onClick={() => setShowDeleteConfirm(false)}>
                        Cancel
                      </Button>
                      <Button className="flex-1 bg-red-700 hover:bg-red-800 text-white"
                        disabled={actionLoading === 'delete'}
                        onClick={handleDelete}>
                        {actionLoading === 'delete' ? 'Deleting...' : 'Delete'}
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              )}
            </>
          )}

          {(isModerator || isAdmin) && game.status === 'in_progress' && (
            <>
              <Button className="w-full bg-purple-600 hover:bg-purple-700"
                onClick={() => setShowCompleteDialog(true)}
                disabled={actionLoading === 'complete'}>
                {actionLoading === 'complete' ? 'Completing...' : 'Mark Game as Completed'}
              </Button>

              {/* Soccer Score Dialog */}
              {showScoreDialog && game.sport_type === 'soccer' && (
                <Card className="border-purple-200 bg-purple-50 mt-3">
                  <CardContent className="p-4">
                    {scoreStep === 'scores' ? (
                      <>
                        <h4 className="font-semibold text-purple-800 mb-3 flex items-center gap-2">
                          <Trophy size={16} /> Enter Final Score
                        </h4>
                        <div className="space-y-3">
                          <div className="flex items-center gap-3">
                            <Label className="w-24 text-sm font-medium">{game.teams[0]?.team_name || 'Team A'}</Label>
                            <div className="flex items-center gap-2">
                              <Button variant="outline" size="sm" className="h-8 w-8 p-0"
                                onClick={() => setTeamAScore(Math.max(0, teamAScore - 1))}>-</Button>
                              <span className="w-8 text-center font-bold text-lg">{teamAScore}</span>
                              <Button variant="outline" size="sm" className="h-8 w-8 p-0"
                                onClick={() => setTeamAScore(teamAScore + 1)}>+</Button>
                            </div>
                          </div>
                          <div className="flex items-center gap-3">
                            <Label className="w-24 text-sm font-medium">{game.teams[1]?.team_name || 'Team B'}</Label>
                            <div className="flex items-center gap-2">
                              <Button variant="outline" size="sm" className="h-8 w-8 p-0"
                                onClick={() => setTeamBScore(Math.max(0, teamBScore - 1))}>-</Button>
                              <span className="w-8 text-center font-bold text-lg">{teamBScore}</span>
                              <Button variant="outline" size="sm" className="h-8 w-8 p-0"
                                onClick={() => setTeamBScore(teamBScore + 1)}>+</Button>
                            </div>
                          </div>
                          <p className="text-xs text-purple-600">Total goals: {teamAScore + teamBScore}</p>
                        </div>
                        <div className="flex gap-2 mt-4">
                          <Button variant="outline" className="flex-1" onClick={() => setShowScoreDialog(false)}>Cancel</Button>
                          {teamAScore + teamBScore > 0 ? (
                            <Button className="flex-1 bg-purple-600 hover:bg-purple-700" onClick={() => {
                              setGoalScorers({});
                              setGoalTimes({});
                              setScoreStep('scorers');
                            }}>Next: Goal Scorers</Button>
                          ) : (
                            <Button className="flex-1 bg-purple-600 hover:bg-purple-700"
                              disabled={actionLoading === 'complete'}
                              onClick={() => {
                                handleAction('complete', () => api.completeGame(game.id, {
                                  played_user_ids: pendingPlayedUserIds ?? game.selected_players.map(p => p.user_id),
                                  team_a_score: teamAScore, team_b_score: teamBScore, goal_scorers: []
                                }));
                                setShowScoreDialog(false);
                              }}>
                              {actionLoading === 'complete' ? 'Completing...' : 'Complete Game (0-0)'}
                            </Button>
                          )}
                        </div>
                      </>
                    ) : (
                      <>
                        <h4 className="font-semibold text-purple-800 mb-1 flex items-center gap-2">
                          <Trophy size={16} /> Who Scored?
                        </h4>
                        <p className="text-xs text-purple-600 mb-3">
                          Total goals: {teamAScore + teamBScore} | Attributed: {Object.values(goalScorers).reduce((a, b) => a + b, 0)} of {teamAScore + teamBScore}
                          {Object.values(goalScorers).reduce((a, b) => a + b, 0) < teamAScore + teamBScore && 
                            ` (${teamAScore + teamBScore - Object.values(goalScorers).reduce((a, b) => a + b, 0)} unattributed — may include self-goals)`}
                        </p>
                        <div className="space-y-2 max-h-64 overflow-y-auto">
                          {playedParticipants.map(player => {
                            const currentGoals = goalScorers[player.user_id] || 0;
                            const totalAttributed = Object.values(goalScorers).reduce((a, b) => a + b, 0);
                            const totalGoals = teamAScore + teamBScore;
                            const canAdd = totalAttributed < totalGoals;
                            return (
                              <div key={player.user_id} className="bg-white rounded p-2">
                              <div className="flex items-center justify-between">
                                <span className="text-sm">{formatPlayerDisplay(player.name, player.phone, undefined, player.display_name)}</span>
                                <div className="flex items-center gap-2">
                                  <Button variant="outline" size="sm" className="h-7 w-7 p-0 text-xs"
                                    disabled={currentGoals === 0}
                                    onClick={() => setGoalScorers(prev => ({
                                      ...prev, [player.user_id]: Math.max(0, (prev[player.user_id] || 0) - 1)
                                    }))}>-</Button>
                                  <span className="w-6 text-center font-semibold text-sm">{currentGoals}</span>
                                  <Button variant="outline" size="sm" className="h-7 w-7 p-0 text-xs"
                                    disabled={!canAdd}
                                    onClick={() => setGoalScorers(prev => ({
                                      ...prev, [player.user_id]: (prev[player.user_id] || 0) + 1
                                    }))}>+</Button>
                                </div>
                              </div>
                                <GoalTimeInputs count={currentGoals} win={goalWindow(game.game_time, game.duration_minutes)}
                                  values={goalTimes[player.user_id] || []}
                                  onChange={v => setGoalTimes(prev => ({ ...prev, [player.user_id]: v }))} />
                              </div>
                            );
                          })}
                        </div>
                        <div className="flex gap-2 mt-4">
                          <Button variant="outline" className="flex-1" onClick={() => setScoreStep('scores')}>Back</Button>
                          <Button className="flex-1 bg-purple-600 hover:bg-purple-700"
                            disabled={actionLoading === 'complete'
                              || Object.values(goalTimes).some(t => t.some(v => !inGoalWindow(v, goalWindow(game.game_time, game.duration_minutes))))}
                            onClick={() => {
                              const scorersList = Object.entries(goalScorers)
                                .filter(([, goals]) => goals > 0)
                                .map(([userId, goals]) => ({
                                  user_id: Number(userId), goals,
                                  goal_times: (goalTimes[Number(userId)] || []).slice(0, goals).filter(Boolean),
                                }));
                              handleAction('complete', () => api.completeGame(game.id, {
                                played_user_ids: pendingPlayedUserIds ?? game.selected_players.map(p => p.user_id),
                                team_a_score: teamAScore, team_b_score: teamBScore, goal_scorers: scorersList
                              }));
                              setShowScoreDialog(false);
                            }}>
                            {actionLoading === 'complete' ? 'Completing...' : 'Complete Game'}
                          </Button>
                        </div>
                      </>
                    )}
                  </CardContent>
                </Card>
              )}

              <CompleteGameDialog
                open={showCompleteDialog}
                onOpenChange={setShowCompleteDialog}
                onComplete={handlePlayersSelected}
                selectedPlayers={game.selected_players}
                waitingList={game.waiting_list}
                paidIds={paidIds}
                maxPlayers={game.max_players}
                groundCost={game.ground_cost}
                currency={currency}
                isSoccer={game.sport_type === 'soccer' && game.teams.length >= 2}
              />
            </>
          )}

          <EditCompletedGameDialog
            open={showEditResultDialog}
            onOpenChange={setShowEditResultDialog}
            onSave={handleEditResult}
            allPlayers={[...game.selected_players, ...game.waiting_list]}
            teams={game.teams}
            gameScore={game.game_score}
            goalScorers={game.goal_scorers}
            groundCost={game.ground_cost}
            currency={currency}
            paidIds={paidIds}
            rosterLockedDays={game.roster_locked ? (game.roster_edit_days ?? 3) : undefined}
            loading={actionLoading === 'edit-result'}
            gameTime={game.game_time}
            durationMinutes={game.duration_minutes}
            potdUserId={game.potd_player_id ?? null}
          />

          {/* Pay-first player: added to the list only once paid */}
          {myAwaiting && (
            <Card className="border-orange-200 bg-orange-50" data-testid="pay-first-card">
              <CardContent className="p-4">
                <h4 className="font-semibold text-orange-800 mb-1 flex items-center gap-2">
                  <CreditCard size={16} /> Pay to Confirm Your Spot
                </h4>
                <p className="text-xs text-orange-700 mb-1">Your name is added to the list once your payment is received.</p>
                <p className="text-sm text-orange-700 mb-2">Amount: <strong>{formatMoney(myAwaiting.due ?? perPerson, currency)}</strong></p>
                {game.receiver ? <p className="text-sm text-orange-700 mb-3"><PayTo receiver={game.receiver} /></p> : game.payee && (
                  <p className="text-sm text-orange-700 mb-3">
                    Pay to: <strong>{game.payee.name}</strong> - <a href={`tel:${game.payee.phone}`} className="underline">{formatPhone(game.payee.phone)}</a>
                  </p>
                )}
                {payOnlineAvailable ? (
                  <>
                    <div className="mb-2"><FeeBreakdownTable breakdown={myAwaitingFees} fees={gameFees} currency={currency} /></div>
                    <Button className="w-full bg-orange-600 hover:bg-orange-700" data-testid="pay-first-online"
                      onClick={() => setPayPreview(myAwaitingFees)}
                      disabled={actionLoading === 'pay'}>
                      <Wallet size={16} className="mr-1" />
                      {actionLoading === 'pay' ? 'Opening payment...' : `Pay ${formatMoney(myAwaitingFees.total.toFixed(0), currency)} online`}
                    </Button>
                  </>
                ) : (
                  <p className="text-xs text-orange-700">After paying, ask the moderator to mark your payment as received.</p>
                )}
              </CardContent>
            </Card>
          )}

          <Dialog open={!!payPreview} onOpenChange={o => { if (!o) setPayPreview(null); }}>
            <DialogContent className="max-w-sm" data-testid="pay-preview">
              <DialogHeader><DialogTitle className="flex items-center gap-2"><Wallet size={16} /> Where your money goes</DialogTitle></DialogHeader>
              {payPreview && (
                <div className="space-y-2 text-sm">
                  {[
                    [`${game.payee?.name || 'Payment receiver'} (ground share)`, payPreview.base],
                    [`App Fee (${gameFees.commission_percent}%${payPreview.app_fee_gst > 0 ? ' + GST' : ''})`, payPreview.app_fee + payPreview.app_fee_gst],
                    [`Cashfree (gateway fee ${gameFees.fee_percent}%${gameFees.gst_percent > 0 ? ` + ${gameFees.gst_percent}% GST` : ''})`, payPreview.gateway_fee],
                  ].map(([label, amt]) => (
                    <div key={label as string} className="flex justify-between gap-2">
                      <span className="text-gray-700">{label}</span>
                      <span className="whitespace-nowrap">{formatMoney((amt as number).toFixed(2), currency)}</span>
                    </div>
                  ))}
                  <div className="flex justify-between gap-2 font-semibold border-t pt-2">
                    <span>You pay</span><span>{formatMoney(payPreview.total.toFixed(0), currency)}</span>
                  </div>
                  <p className="text-xs text-gray-500">Cashfree sends the ground share straight to {game.payee?.name || 'the receiver'}'s UPI.</p>
                  <Button className="w-full bg-orange-600 hover:bg-orange-700" data-testid="pay-continue"
                    onClick={() => { setPayPreview(null); payOnline(game.id); }}>
                    Continue to pay {formatMoney(payPreview.total.toFixed(0), currency)}
                  </Button>
                </div>
              )}
            </DialogContent>
          </Dialog>

          {/* Payment for current user - PrePaid */}
          {isSelectedPlayer && myPlayerRecord && myPlayerRecord.payment_confirmed !== 1 && (game.payment_timing === 'before' || myPlayerRecord.must_prepay) && (game.status === 'voting_open' || game.status === 'in_progress') && (
            <Card className="border-orange-200 bg-orange-50">
              <CardContent className="p-4">
                <h4 className="font-semibold text-orange-800 mb-1 flex items-center gap-2">
                  <CreditCard size={16} /> Pay Before the Game
                </h4>
                {game.payment_timing !== 'before' && (
                  <p className="text-xs text-orange-700 mb-1">The moderator has asked you to pay before this game.</p>
                )}
                <p className="text-sm text-orange-700 mb-2">Amount: <strong>{formatMoney(game.cost_per_person, currency)}</strong></p>
                {game.receiver ? <p className="text-sm text-orange-700 mb-3"><PayTo receiver={game.receiver} /></p> : game.payee && (
                  <p className="text-sm text-orange-700 mb-3">
                    Pay to: <strong>{game.payee.name}</strong> - <a href={`tel:${game.payee.phone}`} className="underline">{formatPhone(game.payee.phone)}</a>
                  </p>
                )}
                {payOnlineAvailable ? (
                  <>
                    <div className="mb-2"><FeeBreakdownTable breakdown={myFeeBreakdown} fees={gameFees} currency={currency} /></div>
                    <Button className="w-full bg-orange-600 hover:bg-orange-700" data-testid="pay-online"
                      onClick={() => setPayPreview(myFeeBreakdown)}
                      disabled={actionLoading === 'pay'}>
                      <Wallet size={16} className="mr-1" />
                      {actionLoading === 'pay' ? 'Opening payment...' : `Pay ${formatMoney(myFeeBreakdown.total.toFixed(0), currency)} online`}
                    </Button>
                  </>
                ) : (
                  <Button className="w-full bg-orange-600 hover:bg-orange-700" data-testid="mark-paid"
                    onClick={() => setProofGameOpen(true)}
                    disabled={actionLoading === 'pay' || myProofPending}>
                    {actionLoading === 'pay' ? 'Recording...' : myProofPending ? 'Sent: awaiting confirmation' : 'Mark as Paid'}
                  </Button>
                )}
              </CardContent>
            </Card>
          )}
        </div>

        <MarkPaidDialog gameId={proofGameOpen ? game.id : null}
          amount={formatMoney(myPaidSoFar > 0 ? dueAmount(myPendingAmount) : perPerson.toFixed(0), currency)}
          payee={game.payee?.name} onClose={() => setProofGameOpen(false)}
          onDone={() => handleAction('pay', async () => {})} />
        <ProofViewer url={proofUrl} note={proofNote} onClose={() => { if (proofUrl) URL.revokeObjectURL(proofUrl); setProofUrl(''); setProofNote(''); }} />

        {canCreateTeams && game.teams.length === 0 && (
          <Card className="border-blue-200 bg-blue-50">
            <CardContent className="p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-medium text-blue-800 flex items-center gap-2">
                  <Users size={16} /> {game.selected_players.length}/{game.max_players} confirmed
                </p>
                {!showTeamForm && (
                  <Button size="sm" className="bg-blue-600 hover:bg-blue-700" data-testid="open-team-form"
                    onClick={() => setShowTeamForm(true)}>Create Teams</Button>
                )}
              </div>
              {showTeamForm && (<div className="mt-3">
              <div className="space-y-2 mb-3">
                <Label className="text-xs">Number of teams</Label>
                <Select value={teamCount} onValueChange={handleTeamCountChange}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="2">2 Teams</SelectItem>
                    <SelectItem value="3">3 Teams</SelectItem>
                    <SelectItem value="4">4 Teams</SelectItem>
                  </SelectContent>
                </Select>
                <Label className="text-xs">Team names and jersey colours</Label>
                {teamNames.slice(0, parseInt(teamCount)).map((name, i) => (
                  <div key={i} className="flex gap-2">
                    <Input value={name} className="min-w-0"
                      onChange={e => {
                        const updated = [...teamNames];
                        updated[i] = e.target.value;
                        setTeamNames(updated);
                      }}
                      placeholder={`Team ${i + 1} name`} />
                    <JerseyPicker value={teamColors[i] || ''} testId={`jersey-new-${i}`}
                      taken={teamColors.slice(0, parseInt(teamCount)).filter((_, j) => j !== i)}
                      onChange={v => setTeamColors(c => c.map((x, j) => (j === i ? v : x)))} />
                  </div>
                ))}
              </div>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => setShowTeamForm(false)}>Cancel</Button>
                <Button className="flex-1 bg-blue-600 hover:bg-blue-700" data-testid="create-teams-submit"
                  onClick={handleCreateTeams} disabled={actionLoading === 'create-teams'}>
                  {actionLoading === 'create-teams' ? 'Creating...' : 'Create Teams'}
                </Button>
              </div>
              </div>)}
            </CardContent>
          </Card>
        )}

        {game.teams.length > 0 && (
          <Card>
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base flex items-center gap-2"><Users size={16} /> Teams</CardTitle>
                {(isAdmin || isModerator) && (
                  <Button size="sm" variant="outline" className="text-red-500 border-red-300"
                    onClick={handleDeleteTeams} disabled={actionLoading === 'delete-teams'}>
                    Remove Teams
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="p-4 pt-0 space-y-3">
              {(isAdmin || isModerator) && (
                <p className="text-xs text-gray-500">Drag players between teams to reassign them</p>
              )}
              {game.teams.map(team => (
                <div key={team.id}
                  className="bg-gray-50 rounded-lg p-3 border-2 border-dashed border-gray-200"
                  onDragOver={handleDragOver}
                  onDrop={() => handleDrop(team.id)}>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <h5 className="font-semibold text-sm flex items-center gap-2">
                      <JerseySwatch color={team.jersey_color} /> {team.team_name}
                      {team.jersey_color && !(isAdmin || isModerator) && <span className="text-xs font-normal text-gray-500">({team.jersey_color})</span>}
                    </h5>
                    {(isAdmin || isModerator) && (
                      <JerseyPicker value={team.jersey_color || ''} testId={`jersey-${team.id}`}
                        taken={game.teams.filter(t => t.id !== team.id).map(t => t.jersey_color || '').filter(Boolean)}
                        onChange={v => handleAction(`jersey-${team.id}`, () => api.setTeamJersey(game.id, team.id, v))} />
                    )}
                  </div>
                  <div className="space-y-1">
                    {getTeamPlayers(team.id).map(player => (
                      <div key={player.id}
                        draggable={(isAdmin || isModerator) ? true : false}
                        onDragStart={() => handleDragStart(player)}
                        className={`flex items-center gap-2 text-sm p-1.5 bg-white rounded ${(isAdmin || isModerator) ? 'cursor-grab active:cursor-grabbing' : ''}`}>
                        {(isAdmin || isModerator) && <GripVertical size={12} className="text-gray-400" />}
                        <span className="flex-1">{formatPlayerDisplay(player.name, player.phone, undefined, player.display_name)}</span>
                        {player.payment_confirmed === 1 && <CheckCircle size={14} className="text-green-600" />}
                      </div>
                    ))}
                    {getTeamPlayers(team.id).length === 0 && (
                      <p className="text-xs text-gray-400 py-2 text-center">Drop players here</p>
                    )}
                  </div>
                </div>
              ))}

              {getUnassignedPlayers().length > 0 && (
                <div className="bg-yellow-50 rounded-lg p-3 border-2 border-dashed border-yellow-200"
                  onDragOver={handleDragOver}
                  onDrop={() => handleDrop(null)}>
                  <h5 className="font-semibold text-sm mb-2 text-yellow-700">Unassigned</h5>
                  <div className="space-y-1">
                    {getUnassignedPlayers().map(player => (
                      <div key={player.id}
                        draggable={(isAdmin || isModerator) ? true : false}
                        onDragStart={() => handleDragStart(player)}
                        className={`flex items-center gap-2 text-sm p-1.5 bg-white rounded ${(isAdmin || isModerator) ? 'cursor-grab active:cursor-grabbing' : ''}`}>
                        {(isAdmin || isModerator) && <GripVertical size={12} className="text-gray-400" />}
                        <span className="flex-1">{formatPlayerDisplay(player.name, player.phone, undefined, player.display_name)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* Payment Tracking */}
        {game.status === 'completed' && (game.payment_summary.total > 0 || (game.payment_details && game.payment_details.length > 0)) && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2"><CurrencyIcon currency={currency} size={16} /> Payment Tracking</CardTitle>
            </CardHeader>
            <CardContent className="p-4 pt-0">
              <div className="grid grid-cols-3 gap-4 text-center mb-4">
                <div className="bg-gray-50 rounded-lg p-2">
                  <p className="text-lg font-bold text-gray-800">{formatMoney(totalOutstanding.toFixed(0), currency)}</p>
                  <p className="text-xs text-gray-500">Total Outstanding</p>
                </div>
                <div className="bg-green-50 rounded-lg p-2">
                  <p className="text-lg font-bold text-green-600">{formatMoney(totalReceived.toFixed(0), currency)}</p>
                  <p className="text-xs text-gray-500">Received</p>
                </div>
                <div className="bg-red-50 rounded-lg p-2">
                  <p className="text-lg font-bold text-red-600">{formatMoney(pendingAmount.toFixed(0), currency)}</p>
                  <p className="text-xs text-gray-500">Pending</p>
                </div>
              </div>
              {(excessAmount > 0 || game.payment_collection === 'app') && (
                <p className="text-xs text-gray-600 -mt-2 mb-3 text-center" data-testid="payment-tracking-note">
                  {excessAmount > 0 && <span className="text-amber-600 font-medium">Excess to return: {formatMoney(excessAmount, currency)}. </span>}
                  {game.payment_collection === 'app' && 'Amounts are ground shares; app and gateway fees are extra for online payers.'}
                </p>
              )}
              <div className="grid grid-cols-3 gap-4 text-center mb-4">
                <div><p className="text-2xl font-bold text-gray-800">{game.payment_summary.total}</p><p className="text-xs text-gray-500">Total Players</p></div>
                <div><p className="text-2xl font-bold text-green-600">{game.payment_summary.paid}</p><p className="text-xs text-gray-500">Paid</p></div>
                <div><p className={`text-2xl font-bold ${game.payment_summary.pending > 0 ? 'text-red-600' : 'text-gray-400'}`}>{game.payment_summary.pending}</p><p className="text-xs text-gray-500">Pending</p></div>
              </div>

              {unpaidPlayers.length > 0 && (isModerator || isAdmin || game.is_receiver) && (
                <div>
                  <Button className="w-full bg-green-600 hover:bg-green-700" data-testid="open-remind" onClick={() => setShowRemind(true)}>
                    <MessageCircle size={16} className="mr-2" /> Remind Unpaid via WhatsApp
                  </Button>
                  <Dialog open={showRemind} onOpenChange={setShowRemind}>
                    <DialogContent className="max-w-sm" data-testid="remind-dialog">
                      <DialogHeader><DialogTitle className="flex items-center gap-2"><Bell size={16} /> Payment Reminder</DialogTitle></DialogHeader>
                      <div className="bg-white rounded-lg p-3 text-sm font-mono whitespace-pre-wrap mb-3 border max-h-[50vh] overflow-y-auto">
                        {generateRemindMsg()}
                      </div>
                      <div className="flex gap-2">
                        <Button className="flex-1 bg-green-600 hover:bg-green-700"
                          onClick={() => window.open(`https://wa.me/?text=${encodeURIComponent(generateRemindMsg())}`, '_blank')}>
                          <MessageCircle size={16} className="mr-2" /> Share on WhatsApp
                        </Button>
                        <Button variant="outline" onClick={() => navigator.clipboard.writeText(generateRemindMsg())}>Copy</Button>
                      </div>
                      <Button variant="outline" className="w-full mt-2 border-green-300 text-green-700"
                        onClick={() => handleAction('remind', async () => { const r = await api.remindUnpaid(game.id); notify(r.message); })}
                        disabled={actionLoading === 'remind'}>
                        <Bell size={16} className="mr-2" />
                        {actionLoading === 'remind' ? 'Sending...' : 'Send In-App Reminder to Unpaid'}
                      </Button>
                    </DialogContent>
                  </Dialog>
                </div>
              )}
            </CardContent>
          </Card>
        )}

          <Card id="players-card" className="relative !mt-10 rounded-tl-none">
            <CardHeader className="pb-2">
              <div className="absolute bottom-full -left-px flex gap-1" role="tablist">
                {(['current', 'log'] as const).map(t => (
                  <button key={t} type="button" role="tab" aria-selected={playersTab === t} data-testid={`players-tab-${t}`}
                    onClick={() => setPlayersTab(t)}
                    className={`-mb-px px-4 py-1 rounded-t-lg text-xs border ${playersTab === t
                      ? 'relative z-10 bg-white text-green-700 font-semibold border-gray-200 border-t-2 border-t-green-600 border-b-white'
                      : 'bg-gray-100 text-gray-500 border-gray-200 hover:bg-gray-50'}`}>
                    {t === 'current' ? 'Current' : 'Log'}
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-between">
                <CardTitle className="text-base flex items-center gap-2">
                  <Users size={16} /> {playersTab === 'log' ? 'Game Log' : `Confirmed Players (${game.selected_players.length}/${game.max_players})`}
                </CardTitle>
                {game.status === 'completed' && playersTab === 'current' && canPayDetails && (
                  <label className="flex items-center gap-2 cursor-pointer">
                    <Checkbox checked={showPaymentDetails} onCheckedChange={(v) => setShowPaymentDetails(!!v)} />
                    <span className="text-xs text-gray-600">Payment Details</span>
                  </label>
                )}
              </div>
            </CardHeader>
            {playersTab === 'log' ? (
              <CardContent className="p-4 pt-0"><GameLog gameId={game.id} /></CardContent>
            ) : (
            <CardContent className="p-4 pt-0 space-y-3">
              {game.note_before_players && (
                <div className="text-sm text-gray-700 bg-yellow-50 p-2 rounded border border-yellow-100 whitespace-pre-wrap">
                  {game.note_before_players}
                </div>
              )}
              {(isAdmin || isModerator || isGroundManagement) && game.status === 'completed' && game.roster_locked && (
                <p className="text-xs text-gray-500" data-testid="roster-locked">
                  Players can't be added or removed {game.roster_edit_days ?? 3} days after the game.
                </p>
              )}
              {(isAdmin || isModerator || isGroundManagement) && game.status !== 'cancelled' && !(game.status === 'completed' && game.roster_locked) && (
                <div className="space-y-2">
                  <Label className="text-xs text-gray-500 flex items-center gap-1"><Search size={12} /> {game.status === 'completed' ? 'Add a player who played (cost is re-split)' : 'Add player by name or phone'}</Label>
                  <div className="relative">
                    <Search size={14} className="absolute left-2 top-2.5 text-gray-400" />
                    <Input
                      placeholder="Type first few characters..."
                      value={addPlayerSearch}
                      onChange={(e) => setAddPlayerSearch(e.target.value)}
                      className="pl-8 text-sm"
                    />
                  </div>
                  {addPlayerSearch.trim() && (
                    <div className="border rounded-md divide-y max-h-36 overflow-y-auto">
                      {availableForNomination
                        .filter(matchesAddSearch)
                        .slice(0, 6)
                        .map(u => (
                          <button
                            key={u.id}
                            type="button"
                            disabled={addingPlayerId === u.id}
                            onClick={async () => {
                              if (game.status === 'completed') {
                                const n = game.selected_players.length;
                                if (!await appConfirm(`Add ${u.name}? ${shareChangeText(game.ground_cost, n, n + 1, currency)} Continue?`)) return;
                              }
                              setAddingPlayerId(u.id);
                              try {
                                await api.nominatePlayer(game.id, u.id);
                                await loadGame();
                                setAddPlayerSearch('');
                              } catch (err: unknown) {
                                setError(err instanceof Error ? err.message : 'Failed to add player');
                              } finally {
                                setAddingPlayerId(null);
                              }
                            }}
                            className="w-full text-left px-3 py-2 text-sm hover:bg-green-50 flex items-center justify-between"
                          >
                            <span className="min-w-0">{u.name}{u.display_name ? ` (${u.display_name})` : ''}
                              <span className="ml-2 text-xs text-gray-400">{formatPhone(u.phone)}</span></span>
                            <Plus size={14} className="text-green-600 shrink-0" />
                          </button>
                        ))}
                      {availableForNomination.filter(matchesAddSearch).length === 0 && (
                        <p className="px-3 py-2 text-xs text-gray-400">No matching players</p>
                      )}
                    </div>
                  )}
                </div>
              )}
              {game.selected_players.length === 0 ? (
                <p className="text-sm text-gray-400">No players yet</p>
              ) : (
                <div className="space-y-2">
                  {game.selected_players.map((player) => {
                    const playerVotes = potdResults.find(r => r.player_id === player.user_id);
                    return (
                    <div key={player.id}>
                      <div className="flex items-center gap-2 text-sm">
                        <button type="button" data-profile-trigger data-testid="player-avatar" aria-label={`View ${player.name}`} onClick={() => openProfile(player.user_id)}>
                      <PlayerAvatar photo={player.photo} gender={player.gender} alt={player.name} />
                    </button>
                        <span className="flex-1">
                          {formatPlayerDisplay(player.name, player.phone, undefined, player.display_name)}{player.position && player.position !== 'Anywhere' ? ` (${player.position})` : ''}
                          {player.tentative && game.status !== 'completed' && <TentativeBadge onRemove={player.user_id === user?.id && !gameIsOver && !isReadOnly ? () => setConfirmPlayOpen(true) : undefined} />}
                          {nudgeButton(player)}
                          {player.user_id === user?.id && <Badge className="ml-1 bg-green-100 text-green-700 text-xs">You</Badge>}
                          {player.user_id === user?.id && game.status === 'completed' && player.payment_confirmed !== 1 && !(game.pay_first_enabled && player.must_prepay) && !myProofPending && (
                            <Button size="sm" className="ml-1 h-5 px-2 text-[11px] bg-orange-600 hover:bg-orange-700" data-testid="row-pay"
                              onClick={() => (payOnlineAvailable ? payOnline(game.id) : setProofGameOpen(true))}>
                              {payOnlineAvailable ? 'Pay' : 'Mark as paid'}
                            </Button>
                          )}
                          {player.user_id === user?.id && myProofPending && player.payment_confirmed !== 1 && (
                            <Badge variant="outline" className="ml-1 text-[10px] px-1 py-0 text-blue-700 border-blue-300" data-testid="proof-awaiting">Sent: awaiting confirmation</Badge>
                          )}
                          {game.pay_first_enabled && player.must_prepay && player.payment_confirmed !== 1 && (
                            <Badge variant="outline" className="ml-1 text-[10px] px-1 py-0 text-orange-700 border-orange-300">Pay first</Badge>
                          )}
                        </span>
                        {/* Profile info */}
                        <PlayerInfoButton player={player} />

                        {/* When Payment Details checkbox is NOT checked: show icons + POTD votes */}
                        {!payDetails && (
                          <>
                            <PaymentIcon
                              pd={paymentByUser.get(player.user_id)}
                              share={perPerson}
                              confirmed={player.payment_confirmed === 1}
                              due={game.status === 'completed' || game.payment_timing === 'before' || (!!game.pay_first_enabled && !!player.must_prepay)}
                              currency={currency}
                              hasReceiver={!!game.receiver}
                              onReceived={(game.is_receiver || (isAdmin && !!game.receiver)) ? async (ok) => {
                                if (ok || await appConfirm(`Not received from ${player.name}? Their payment is cleared and they are asked to pay again.`)) {
                                  handleAction(ok ? 'received' : 'not-received', () => api.confirmReceived(game.id, player.user_id, ok));
                                }
                              } : undefined}
                              onViewProof={(isModerator || isAdmin || game.is_receiver || player.user_id === user?.id)
                                ? () => {
                                  const ppd = paymentByUser.get(player.user_id);
                                  setProofNote(ppd?.proof_note || '');
                                  if (ppd?.has_proof) api.getPaymentProof(game.id, player.user_id).then(setProofUrl).catch((e: Error) => setError(e.message));
                                }
                                : undefined}
                              onConfirmProof={(isModerator || isAdmin) ? () => {
                                handleAction('confirm-proof', () => api.markPaidWithComment(game.id, player.user_id, 'Confirmed payment details'));
                              } : undefined}
                              onRejectProof={(isModerator || isAdmin || game.is_receiver) ? async () => {
                                if (await appConfirm(`Reject ${player.name}'s payment details? They are asked to check and send them again.`)) {
                                  handleAction('reject-proof', () => api.rejectProof(game.id, player.user_id));
                                }
                              } : undefined}
                              onSettle={(isModerator || isAdmin) ? async (amt) => {
                                if (await appConfirm(`Returned ${formatMoney(amt, currency)} to this player offline? This marks the excess as settled.`)) {
                                  handleAction('settle', () => api.settleExcess(game.id, player.user_id));
                                }
                              } : undefined}
                            />
                            {game.status === 'completed' && playerVotes && playerVotes.points > 0 && (
                              <PotdPointsBadge result={playerVotes} />
                            )}
                          </>
                        )}

                        {/* When Payment Details checkbox IS checked: show Mark as Paid + Pay columns */}
                        {payDetails && player.payment_confirmed !== 1 && (isModerator || isAdmin) && player.user_id !== user?.id && (
                          <>
                            <Button size="sm" variant="outline" className="h-6 px-2 text-xs text-green-600 border-green-300"
                              onClick={() => {
                                const now = new Date();
                                const dateStr = now.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
                                const timeStr = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
                                setMarkPaidComment(`Payment Marked as Paid by ${user?.user_code || 'Moderator'} on ${dateStr} ${timeStr}`);
                                setMarkPaidPlayerId(player.user_id);
                              }}>
                              Mark as Paid
                            </Button>
                          </>
                        )}
                        {payDetails && player.payment_confirmed === 1 && (
                          <Badge className="bg-green-100 text-green-700 text-xs">Paid</Badge>
                        )}
                        {removableStage && <RemovePlayerButton allowed={canRemove(player)} paid={hasPaid(player.user_id)} onRemove={() => removePlayer(player)} />}


                        {/* Fallback: non-completed games still show old mark paid button */}
                        {!payDetails && (isModerator || isAdmin) && player.payment_confirmed !== 1 && (game.status === 'in_progress') && (
                          <Button size="sm" variant="outline" className="h-6 px-2 text-xs text-green-600 border-green-300"
                            onClick={() => handleAction(`mark-paid-${player.user_id}`, () => api.markPaymentMade(game.id, player.user_id))}
                            disabled={actionLoading === `mark-paid-${player.user_id}`}>
                            {actionLoading === `mark-paid-${player.user_id}` ? '...' : 'Mark Paid'}
                          </Button>
                        )}
                      </div>

                      {/* Mark as Paid comment dialog (inline) */}
                      {markPaidPlayerId === player.user_id && (
                        <div data-context-menu className="ml-8 mt-2 p-3 bg-green-50 rounded-lg border border-green-200 space-y-2">
                          <Label className="text-xs font-medium text-green-800">Reference / Comment</Label>
                          <Textarea
                            value={markPaidComment}
                            onChange={e => setMarkPaidComment(e.target.value)}
                            rows={2}
                            className="text-sm"
                          />
                          <div className="flex gap-2">
                            <Button size="sm" className="bg-green-600 hover:bg-green-700 text-xs"
                              disabled={actionLoading === `mark-paid-${player.user_id}`}
                              onClick={async () => {
                                setActionLoading(`mark-paid-${player.user_id}`);
                                try {
                                  await api.markPaidWithComment(game.id, player.user_id, markPaidComment);
                                  setMarkPaidPlayerId(null);
                                  setMarkPaidComment('');
                                  await loadGame();
                                } catch (err) {
                                  setError(err instanceof Error ? err.message : 'Failed');
                                } finally {
                                  setActionLoading('');
                                }
                              }}>
                              {actionLoading === `mark-paid-${player.user_id}` ? 'Saving...' : 'Confirm Payment'}
                            </Button>
                            <Button size="sm" variant="outline" className="text-xs"
                              onClick={() => { setMarkPaidPlayerId(null); setMarkPaidComment(''); }}>Cancel</Button>
                          </div>
                        </div>
                      )}
                    </div>
                    );
                  })}
                </div>
              )}
              {game.note_after_players && (
                <div className="text-sm text-gray-700 bg-yellow-50 p-2 rounded border border-yellow-100 whitespace-pre-wrap mt-3">
                  {game.note_after_players}
                </div>
              )}
            </CardContent>
            )}
          </Card>

        {game.pay_first_enabled && (isModerator || isAdmin) && (game.awaiting_payment?.length ?? 0) > 0 && (
          <Card data-testid="awaiting-payment-list">
            <CardHeader className="pb-2">
              <CardTitle className="text-base text-amber-600 flex items-center gap-2">
                <Wallet size={16} /> Awaiting Payment ({game.awaiting_payment!.length})
              </CardTitle>
              <p className="text-xs text-gray-500">Pay-first players. Their name is added to the list once they pay.</p>
            </CardHeader>
            <CardContent className="space-y-2">
              {game.awaiting_payment!.map(p => (
                <div key={p.user_id} className="flex items-center justify-between gap-2 text-sm">
                  <button type="button" className="text-left hover:underline truncate" onClick={() => openProfile(p.user_id)}>
                    {p.display_name || p.name}
                  </button>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-xs text-gray-500">{formatMoney(p.due ?? 0, currency)} due</span>
                    <Button size="sm" variant="outline" className="h-7 text-xs"
                      onClick={() => handleAction(`mark-paid-${p.user_id}`, () => api.markPaymentMade(game.id, p.user_id))}
                      disabled={actionLoading === `mark-paid-${p.user_id}`}>
                      Mark Paid
                    </Button>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        {game.waiting_list.length > 0 && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base text-orange-600">
                <button
                  type="button"
                  className="flex items-center gap-2 w-full text-left"
                  disabled={game.status !== 'completed'}
                  onClick={() => setWaitingOpen(o => !o)}
                  data-testid="waiting-list-toggle"
                >
                  <Clock size={16} /> Waiting List ({game.waiting_list.length})
                  {game.status === 'completed' && (
                    <span className="ml-auto text-xs font-normal text-gray-500">{waitingOpen ? 'Hide' : 'Show'}</span>
                  )}
                </button>
              </CardTitle>
            </CardHeader>
            {(game.status !== 'completed' || waitingOpen) && (
            <CardContent className="p-4 pt-0">
              <div className="space-y-2">
                {game.waiting_list.map((player) => (
                  <div key={player.id} className="flex items-center gap-2 text-sm">
                    <button type="button" data-profile-trigger data-testid="player-avatar" aria-label={`View ${player.name}`} onClick={() => openProfile(player.user_id)}>
                      <PlayerAvatar photo={player.photo} gender={player.gender} alt={player.name} />
                    </button>
                    <span className="flex-1">
                      {formatPlayerDisplay(player.name, player.phone, undefined, player.display_name)}{player.position && player.position !== 'Anywhere' ? ` (${player.position})` : ''}
                      {player.tentative && game.status !== 'completed' && <TentativeBadge onRemove={player.user_id === user?.id && !gameIsOver && !isReadOnly ? () => setConfirmPlayOpen(true) : undefined} />}
                      {nudgeButton(player)}
                      {player.user_id === user?.id && <Badge className="ml-1 bg-orange-100 text-orange-700 text-xs">You</Badge>}
                    </span>
                    <PlayerInfoButton player={player} />
                    {game.status === 'completed' && (isAdmin || isModerator || isGroundManagement) && (
                      <Button size="sm" variant="outline" className="h-6 px-2 text-xs" data-testid="mark-played"
                        onClick={() => handleAction('nominate', () => api.nominatePlayer(game.id, player.user_id))}>
                        + Played
                      </Button>
                    )}
                    {removableStage && <RemovePlayerButton allowed={canRemove(player)} paid={hasPaid(player.user_id)} onRemove={() => removePlayer(player)} />}
                  </div>
                ))}
              </div>
            </CardContent>
            )}
          </Card>
        )}


        {game.status === 'completed' && isSelectedPlayer && !isReadOnly && potdVotingOpen && (
          <Card className="border-yellow-200 bg-yellow-50">
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2 text-yellow-700">
                <Star size={16} /> Nominate Player of the Day
              </CardTitle>
              {potdDeadline && (
                <p className="text-xs text-yellow-600">Nominations close: {potdDeadline}</p>
              )}
              {potdMyVotes.length > 0 && (
                <p className="text-xs text-green-600 font-medium">You have already voted. You can update your votes below.</p>
              )}
            </CardHeader>
            <CardContent className="p-4 pt-0 space-y-3">
              {/* 1st Preference (Required) */}
              <div>
                <Label className="text-xs font-semibold text-yellow-800">1st Preference (3 pts) *</Label>
                <PersonSearch value={potdFirstPref} testId="potd-first" placeholder="Type best player's name..."
                  onChange={(v) => {
                    setPotdFirstPref(v);
                    if (v && v === potdSecondPref) setPotdSecondPref('');
                    if (v && v === potdThirdPref) setPotdThirdPref('');
                  }}
                  options={game.selected_players.filter(p => !p.is_guest && p.user_id !== user?.id).map(p => ({ id: p.user_id, label: formatPlayerDisplay(p.name, p.phone, undefined, p.display_name), search: `${p.name} ${p.display_name ?? ''} ${p.phone}`, photo: p.photo || null, gender: p.gender }))} />
              </div>
              {/* 2nd Preference (Optional) */}
              <div>
                <Label className="text-xs font-semibold text-yellow-700">2nd Preference (2 pts)</Label>
                <PersonSearch value={potdSecondPref} testId="potd-second" placeholder="Optional - type 2nd best..."
                  onChange={(v) => {
                    setPotdSecondPref(v);
                    if (!v || v === potdThirdPref) setPotdThirdPref('');
                  }}
                  options={game.selected_players
                    .filter(p => !p.is_guest && p.user_id !== user?.id && String(p.user_id) !== potdFirstPref)
                    .map(p => ({ id: p.user_id, label: formatPlayerDisplay(p.name, p.phone, undefined, p.display_name), search: `${p.name} ${p.display_name ?? ''} ${p.phone}`, photo: p.photo || null, gender: p.gender }))} />
              </div>
              {/* 3rd Preference (Optional, requires 2nd) */}
              <div>
                <Label className="text-xs font-semibold text-yellow-700">3rd Preference (1 pt)</Label>
                <PersonSearch value={potdThirdPref} onChange={setPotdThirdPref} disabled={!potdSecondPref} testId="potd-third"
                  placeholder={potdSecondPref ? 'Optional - type 3rd best...' : 'Pick 2nd first'}
                  options={game.selected_players
                    .filter(p => !p.is_guest && p.user_id !== user?.id && String(p.user_id) !== potdFirstPref && String(p.user_id) !== potdSecondPref)
                    .map(p => ({ id: p.user_id, label: formatPlayerDisplay(p.name, p.phone, undefined, p.display_name), search: `${p.name} ${p.display_name ?? ''} ${p.phone}`, photo: p.photo || null, gender: p.gender }))} />
              </div>
              <Button className="w-full bg-yellow-600 hover:bg-yellow-700"
                disabled={!potdFirstPref || actionLoading === 'potd'}
                onClick={() => handleAction('potd', () =>
                  api.voteRankedPOTD(
                    game.id,
                    Number(potdFirstPref),
                    potdSecondPref ? Number(potdSecondPref) : undefined,
                    potdThirdPref ? Number(potdThirdPref) : undefined
                  )
                )}>
                {actionLoading === 'potd' ? 'Submitting...' : (potdMyVotes.length > 0 ? 'Update Vote' : 'Submit Vote')}
              </Button>
            </CardContent>
          </Card>
        )}

        {game.status === 'completed' && potdWinnerId && <PotdCard game={game} playerId={potdWinnerId}
          result={potdResults.find(r => r.player_id === potdWinnerId)} onOpen={() => setProfileUserId(potdWinnerId)} />}

        {game.status === 'completed' && potdResults.length > 0 && (
          <Card className="border-yellow-200">
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2"><Trophy size={16} className="text-yellow-500" /> Player of the Day Rankings</CardTitle>
            </CardHeader>
            <CardContent className="p-4 pt-0">
              {potdResults.map((r, idx) => {
                const p = [...game.selected_players, ...game.waiting_list].find(x => x.user_id === r.player_id);
                return (
                  <div key={r.player_id} className="flex items-center gap-2 mb-2 p-2 rounded" data-testid="potd-rank">
                    <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${['bg-[#F5C518] text-ink', 'bg-[#C9D1CB] text-ink', 'bg-[#D9A066] text-ink'][idx] ?? 'text-gray-500'}`}>{idx + 1}</span>
                    <button type="button" onClick={() => setProfileUserId(r.player_id)} aria-label={`Open ${r.name}'s profile`} data-testid="potd-avatar">
                      <PlayerAvatar photo={p?.photo} gender={p?.gender} size="md" alt={r.name} />
                    </button>
                    <div className="flex-1 min-w-0">
                      <span className="font-medium text-gray-800">{r.name}</span>
                      <div className="text-xs text-gray-400">
                        {r.first_pref > 0 && <span className="mr-2">1st: {r.first_pref}</span>}
                        {r.second_pref > 0 && <span className="mr-2">2nd: {r.second_pref}</span>}
                        {r.third_pref > 0 && <span>3rd: {r.third_pref}</span>}
                      </div>
                    </div>
                    <Badge variant="outline">{r.points} {r.points === 1 ? 'pt' : 'pts'}</Badge>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        )}

        {game.status !== 'completed' && game.status !== 'cancelled' && !game.is_archived && (
          <Dialog open={confirmPlayOpen} onOpenChange={setConfirmPlayOpen}>
            <DialogContent className="max-w-sm" data-testid="confirm-play-dialog">
              <DialogHeader>
                <DialogTitle>Hurray, so you confirm you will definitely play the game?</DialogTitle>
              </DialogHeader>
              <div className="flex gap-2 justify-end">
                <Button variant="outline" onClick={() => setConfirmPlayOpen(false)}>Cancel</Button>
                <Button className="bg-green-600 hover:bg-green-700 text-white" data-testid="confirm-play"
                  disabled={actionLoading === 'confirm-avail'}
                  onClick={() => { setConfirmPlayOpen(false); handleAction('confirm-avail', () => api.confirmAvailability(game.id)); }}>
                  Confirm
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        )}

        <Dialog open={modTentOpen} onOpenChange={(o) => { setModTentOpen(o); if (!o) setModTentQuery(''); }}>
          <DialogContent className="max-w-sm" data-testid="mod-tentative-dialog">
            <DialogHeader>
              <DialogTitle>Mark a player Tentative</DialogTitle>
            </DialogHeader>
            <Input placeholder="Type first few characters..." value={modTentQuery} data-testid="mod-tentative-search"
              onChange={(e) => setModTentQuery(e.target.value)} />
            <div className="max-h-80 overflow-y-auto divide-y border rounded-md">
              {[...game.selected_players.map(p => ({ p, wl: false })), ...game.waiting_list.map(p => ({ p, wl: true }))]
                .filter(({ p }) => {
                  const q = modTentQuery.trim().toLowerCase();
                  return !q || [p.name, p.display_name, p.phone].some(v => (v || '').toLowerCase().includes(q));
                })
                .map(({ p, wl }) => (
                  <div key={p.user_id} className="flex items-center gap-2 px-2 py-1.5 text-sm" data-testid="mod-tentative-row">
                    <PlayerAvatar photo={p.photo} gender={p.gender} alt={p.name} />
                    <span className="flex-1 truncate">
                      {formatPlayerDisplay(p.name, p.phone, undefined, p.display_name)}
                      {p.user_id === user?.id && <Badge className="ml-1 bg-green-100 text-green-700 text-xs">You</Badge>}
                    </span>
                    <span className={`text-[10px] px-1.5 rounded ${wl ? 'bg-orange-100 text-orange-700' : 'bg-green-100 text-green-700'}`}>{wl ? 'WL' : 'Confirmed'}</span>
                    {p.tentative ? <TentativeBadge /> : (
                      <Button size="sm" variant="outline" className="h-6 px-2 text-xs border-amber-400 text-amber-700 hover:bg-amber-50"
                        disabled={actionLoading === `mod-tent-${p.user_id}`} data-testid="mod-tentative-mark"
                        onClick={() => handleAction(`mod-tent-${p.user_id}`, () => api.markPlayerTentative(game.id, p.user_id))}>
                        Mark
                      </Button>
                    )}
                  </div>
                ))}
            </div>
            <div className="flex justify-end">
              <Button variant="outline" onClick={() => { setModTentOpen(false); setModTentQuery(''); }}>Done</Button>
            </div>
          </DialogContent>
        </Dialog>

        <Dialog open={markTentOpen} onOpenChange={setMarkTentOpen}>
          <DialogContent className="max-w-sm" data-testid="mark-tentative-dialog">
            <DialogHeader>
              <DialogTitle>Not sure you can make it?</DialogTitle>
            </DialogHeader>
            <p className="text-sm text-gray-600">
              You'll show as tentative <TentativeBadge /> to everyone.
              {(game.late_quit_hours ?? 0) > 0 && ` You still pay for the game if you decide to quit just ${game.late_quit_hours} hours before start the game and no one is in queue to take your place`}
            </p>
            <div className="flex gap-2 justify-end">
              <Button variant="outline" onClick={() => setMarkTentOpen(false)}>Cancel</Button>
              <Button className="bg-amber-500 hover:bg-amber-600 text-white" data-testid="mark-tentative-yes"
                onClick={() => { setMarkTentOpen(false); handleAction('mark-tent', () => api.markTentative(game.id)); }}>
                Mark tentative
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        {(shareKind !== 'payment' || isModerator || isAdmin || game.is_receiver) && (
        <Button variant="outline" className="w-full border-green-300 text-green-700 bg-green-50" data-testid="open-share"
          onClick={() => { setShowShare(true); if (!appLinks) api.getAppLinks().then(setAppLinks).catch(() => setAppLinks({ play_store_url: '', app_store_url: '' })); }}>
          <Share2 size={16} className="mr-2" /> {shareKind === 'invite' ? 'Share Game' : shareKind === 'payment' ? 'Share Payment Status' : 'Share Game Summary'}
        </Button>
        )}
        {showShare && (
          <ShareDialog
            title={shareKind === 'invite' ? 'Share Game' : shareKind === 'payment' ? 'Share Payment Status' : 'Share Game Summary'}
            onClose={() => setShowShare(false)}
            tabs={[
              {
                key: 'game',
                label: shareKind === 'invite' ? 'Game' : shareKind === 'payment' ? 'Payment' : 'Summary',
                text: shareKind === 'invite' ? generateStatusMsg() : shareKind === 'payment' ? generateRemindMsg() : generateSummaryMsg(),
                qrUrl: shareKind === 'invite' ? inviteUrl(user?.id, game.id) : undefined,
                extra: (isModerator || isAdmin) && !isReadOnly && shareKind !== 'summary' ? (
                  <Button variant="outline" className="w-full border-green-300 text-green-700" data-testid="share-inapp"
                    disabled={actionLoading === 'broadcast' || actionLoading === 'remind'}
                    onClick={() => shareKind === 'invite'
                      ? handleAction('broadcast', () => api.broadcastStatus(game.id))
                      : handleAction('remind', async () => { const r = await api.remindUnpaid(game.id); notify(r.message); })}>
                    <Bell size={16} className="mr-2" />
                    {actionLoading === 'broadcast' || actionLoading === 'remind' ? 'Sending...' : shareKind === 'invite' ? 'Send as In-App Notification' : 'Send In-App Reminder to Unpaid'}
                  </Button>
                ) : undefined,
              },
              { key: 'install', label: 'Install app', text: installMessage(appLinks, inviteUrl(user?.id), inviteUrl(user?.id, game.id)) },
            ]}
          />
        )}

        {game.status === 'completed' && (insights.auto.length > 0 || insights.notes.length > 0 || isAdmin || isModerator) && (
          <Card className="border-amber-200 bg-amber-50/50" data-testid="goal-insights">
            <CardContent className="p-4">
              <button type="button" onClick={() => setInsightsOpen(o => !o)} data-testid="insights-toggle"
                className="w-full font-semibold text-amber-800 flex items-center gap-2">
                <Lightbulb size={16} /> Insights
                {insights.auto.length + insights.notes.length > 0 && (
                  <span className="text-xs font-normal text-amber-600">({insights.auto.length + insights.notes.length})</span>
                )}
                <ChevronDown size={16} className={`ml-auto transition-transform ${insightsOpen ? 'rotate-180' : ''}`} />
              </button>
              {insightsOpen && (
                <div className="mt-3 space-y-2">
                  <ul className="space-y-1">
                    {insights.auto.map((t, i) => <li key={i} className="text-sm text-amber-900">• {t}</li>)}
                    {insights.notes.map(n => (
                      <li key={n.id} className="text-sm text-amber-900 flex items-start gap-1">
                        <span className="flex-1">• {n.note} <span className="text-[11px] text-amber-600">({n.by_name})</span></span>
                        {(isAdmin || isModerator) && (
                          <button type="button" aria-label="Delete note" className="text-amber-500 hover:text-red-600 p-0.5"
                            onClick={() => api.deleteGameNote(game.id, n.id).then(setInsights).catch(e => notify(e.message))}><X size={14} /></button>
                        )}
                      </li>
                    ))}
                  </ul>
                  {insights.auto.length + insights.notes.length === 0 && (
                    <p className="text-xs text-amber-700">No insights yet.</p>
                  )}
                  {(isAdmin || isModerator) && !isReadOnly && (
                    <div className="flex gap-2 pt-1">
                      <Input value={noteText} onChange={e => setNoteText(e.target.value)} maxLength={500} data-testid="note-input"
                        placeholder="Add an insight, e.g. Anish had a scuffle with Peter today" className="text-sm bg-white" />
                      <Button size="sm" className="bg-amber-600 hover:bg-amber-700" disabled={!noteText.trim()} data-testid="note-add"
                        onClick={() => api.addGameNote(game.id, noteText).then(r => { setInsights(r); setNoteText(''); }).catch(e => notify(e.message))}>
                        <Plus size={14} />
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        )}

        <Separator />
        <p className="text-xs text-gray-400 text-center pb-4">Game ID: {game.id}</p>

        {/* Player Profile Modal */}
        {profileUserId && (
          <PlayerProfileDialog userId={profileUserId} sport={game.sport_type} gameId={game.id} onClose={() => setProfileUserId(null)} />
        )}
      </div>
    </div>
  );
}
