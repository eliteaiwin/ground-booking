import { useState, useEffect, useMemo, Fragment, type ReactNode } from 'react';
import { useAuth } from '../context/AuthContext';
import { gameStartMs } from '../lib/gameStatus';
import { api } from '../services/api';
import { Bell, Plus, Search, Archive, Trash2, Check, Wallet, CalendarDays, Inbox } from 'lucide-react';
import { SwipeRow } from '@/components/SwipeRow';
import { formatMoney, currencySymbol } from '@/lib/currency';
import { notify, appConfirm } from '@/lib/dialogs';
import { Avatar, PageBody, useUnread } from '@/components/AppShell';
import { GameCard, GameCardSkeleton, BallIcon, myStatus, type CardGame } from '@/components/GameCard';
import { gameEndMs, gameWhen, istDays, istGreeting, istLongDate, startsIn } from '@/lib/gameCard';
import { sportLabel } from '@/lib/sports';

type Game = CardGame;

/** Shows game names inside a notification in light-blue italics. */
function highlightGameNames(text: string, names?: string[]): ReactNode {
  const list = (names || []).filter(Boolean);
  if (!list.length) return text;
  const esc = list.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return text.split(new RegExp(`(${esc.join('|')})`, 'g')).map((part, i) =>
    list.includes(part)
      ? <em key={i} className="italic text-sky-700" data-testid="notif-game-name">{part}</em>
      : <Fragment key={i}>{part}</Fragment>);
}

interface Notification {
  id: number;
  game_names?: string[];
  type: string;
  message: string;
  is_read: boolean;
  created_at: string;
  game_title: string;
  sport_type: string;
  game_id?: number | null;
  game_status?: string;
  game_date?: string;
  game_time?: string;
  link?: string;
}

const ARCHIVE_PERIODS = [
  { key: 'week', label: 'Last week', maxDays: 7 },
  { key: 'month', label: 'Last month', maxDays: 30 },
  { key: 'six_months', label: 'Last 6 months', maxDays: 182 },
  { key: 'year', label: 'Last year', maxDays: 365 },
  { key: 'older', label: 'Older', maxDays: Infinity },
] as const;
type ArchivePeriod = typeof ARCHIVE_PERIODS[number]['key'];

// Periods are cumulative ("Last 6 months" includes "Last month"); "Older" is anything beyond a year.
const inArchivePeriod = (gameDate: string, period: ArchivePeriod): boolean => {
  const days = (Date.now() - new Date(`${gameDate}T00:00:00`).getTime()) / 86400000;
  if (period === 'older') return days > 365;
  return days <= ARCHIVE_PERIODS.find(p => p.key === period)!.maxDays;
};

export type DashboardView = 'home' | 'games' | 'notifications';

interface Props {
  onNavigate: (page: string, gameId?: number) => void;
  view?: DashboardView;
}

const GAME_VIEWS = [
  { key: 'active', label: 'Active', title: 'Games from the last 7 days and the next 7 days' },
  { key: 'upcoming', label: 'Upcoming', title: "Games that haven't finished yet" },
  { key: 'all', label: 'All', title: 'Every game not yet archived' },
  { key: 'old', label: '60d+', title: 'Games older than 60 days, including archived ones' },
] as const;
type GamesView = typeof GAME_VIEWS[number]['key'];
const WEEK_MS = 7 * 86400000;

const parseGamesFilter = (raw?: string | null): { view: GamesView; cancelled: boolean } => {
  const parts = (raw || '').split(',');
  const view = GAME_VIEWS.find(v => v.key === parts[0])?.key ?? 'active';
  return { view, cancelled: parts.includes('cancelled') };
};

const inGamesView = (g: { game_date: string; game_time: string; duration_minutes: number; is_archived: boolean; status: string }, view: GamesView): boolean => {
  if (view === 'all') return !g.is_archived || g.status === 'draft';
  const start = gameStartMs(g);
  const now = Date.now();
  if (view === 'old') return start < now - 60 * 86400000;
  if (view === 'upcoming') return g.status !== 'completed' && start + (g.duration_minutes || 0) * 60000 > now;
  return start >= now - WEEK_MS && start <= now + WEEK_MS;
};

interface ReceiverGame {
  id: number; title: string; series_name: string; game_date: string; status: string; nick_name: string; currency: string;
  players: number; owed: number; paid: number; confirmed: number; to_confirm: number; unpaid: number;
}

const chip = (on: boolean) => `h-9 shrink-0 rounded-full border px-3.5 text-[13px] font-semibold transition-colors active:scale-[0.98] ${on ? 'border-brand bg-brand text-white' : 'border-[#DDE3DD] bg-white text-[#2F3B33] hover:bg-canvas'}`;
const H2 = ({ children }: { children: ReactNode }) => <h2 className="font-display text-[17px] font-bold">{children}</h2>;

export default function Dashboard({ onNavigate, view = 'home' }: Props) {
  const { user, isAdmin, isModerator, isGroundManagement, isReceiver, activeRole } = useAuth();
  const [games, setGames] = useState<Game[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const { notifs: shellUnread } = useUnread();
  const [gamesTab, setGamesTab] = useState<'games' | 'archived'>('games');
  const [archivePeriod, setArchivePeriod] = useState<ArchivePeriod>('week');
  const [day, setDay] = useState<string | null>(null);
  const [sport, setSport] = useState('all');
  const [query, setQuery] = useState('');
  const filterKey = `games_filter_${user?.id ?? ''}`;
  const [gamesFilter, setGamesFilterState] = useState(() => parseGamesFilter(localStorage.getItem(filterKey)));
  useEffect(() => {
    if (user?.games_filter !== undefined) setGamesFilterState(parseGamesFilter(user.games_filter || localStorage.getItem(filterKey)));
  }, [user?.id, user?.games_filter]); // eslint-disable-line react-hooks/exhaustive-deps
  const saveGamesFilter = (next: { view: GamesView; cancelled: boolean }) => {
    setGamesFilterState(next);
    const raw = next.view + (next.cancelled ? ',cancelled' : '');
    localStorage.setItem(filterKey, raw);
    api.setGamesFilter(raw).catch(() => {});
  };
  const [receiverGames, setReceiverGames] = useState<ReceiverGame[]>([]);
  useEffect(() => {
    if (isReceiver) api.myReceiverGames().then(setReceiverGames).catch(() => setReceiverGames([]));
  }, [isReceiver]);

  const currency = currencySymbol(user?.currency);
  const canCreate = isAdmin || isModerator || isGroundManagement;
  const name = `${user?.first_name || ''} ${user?.last_name || ''}`.trim() || user?.name || '';

  useEffect(() => { loadData(); }, [activeRole]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadData = async () => {
    try {
      const [gamesData, notifsData] = await Promise.all([api.listGames(), api.getNotifications()]);
      setGames(gamesData);
      setNotifications(notifsData);
      setUnreadCount(notifsData.filter((n: Notification) => !n.is_read).length);
    } catch (err) {
      console.error('Failed to load data:', err);
    } finally {
      setLoaded(true);
    }
  };
  const changed = () => window.dispatchEvent(new Event('notifications-changed'));

  const handleMarkAllRead = async () => {
    await api.markAllRead();
    setNotifications(notifications.map(n => ({ ...n, is_read: true })));
    setUnreadCount(0);
    changed();
  };

  const [swipedId, setSwipedId] = useState<number | null>(null);
  const deleteOne = (n: Notification) => {
    api.deleteNotification(n.id).then(changed).catch(() => {});
    setNotifications(prev => prev.filter(x => x.id !== n.id));
    if (!n.is_read) setUnreadCount(c => Math.max(0, c - 1));
    setSwipedId(null);
  };
  const handleDeleteAll = async () => {
    if (!await appConfirm(`Delete all ${notifications.length} notifications? This can't be undone.`)) return;
    await api.deleteAllNotifications();
    setNotifications([]);
    setUnreadCount(0);
    changed();
  };

  const markOneRead = (n: Notification) => {
    if (n.is_read) return;
    api.markRead(n.id).then(changed).catch(() => {});
    setNotifications(prev => prev.map(x => (x.id === n.id ? { ...x, is_read: true } : x)));
    setUnreadCount(c => Math.max(0, c - 1));
  };

  // Tapping a notification opens what it is about: the game's chat for mentions, otherwise the game.
  const openNotification = (n: Notification) => {
    markOneRead(n);
    if (n.type === 'mention' && !n.game_id) { onNavigate('chat'); return; }
    if (!n.game_id || !n.link) return;
    if (/(Join now!?|Confirm now)$/.test(n.message)) openFromNotification(n);
    else onNavigate(n.link === 'chat' ? 'game-chat' : 'game-detail', n.game_id);
  };

  const openFromNotification = (n: Notification) => {
    if (!n.game_id) return;
    const start = new Date(`${n.game_date}T${(n.game_time || '00:00').slice(0, 5)}`).getTime();
    const open = !!n.game_date && ['draft', 'voting_open'].includes(n.game_status || '') && start > Date.now();
    if (!open) {
      notify('Too late! This game has already started or is no longer open for nomination.');
      return;
    }
    onNavigate('game-detail', n.game_id);
  };

  const openGame = (g: Game, join: boolean) => {
    if (join) sessionStorage.setItem('open_join_game', String(g.id));
    onNavigate('game-detail', g.id);
  };

  const viewGames = (v: GamesView) =>
    games.filter(g => inGamesView(g, v) && (gamesFilter.cancelled || g.status !== 'cancelled'));
  const activeGames = viewGames(gamesFilter.view).sort((a, b) =>
    (gamesFilter.view === 'active' || gamesFilter.view === 'upcoming' ? 1 : -1) * (gameStartMs(a) - gameStartMs(b)));
  const archivedGames = games.filter(g => g.is_archived && g.status !== 'draft');
  const canDeleteDraft = (g: Game) => g.status === 'draft' && (isAdmin || g.created_by === user?.id);
  const deleteDraft = (e: { stopPropagation: () => void }, g: Game) => {
    e.stopPropagation();
    api.deleteGame(g.id).then(() => setGames(prev => prev.filter(x => x.id !== g.id))).catch(err => notify(err.message));
  };
  const archiveCounts: Record<string, number> = Object.fromEntries(
    ARCHIVE_PERIODS.map(p => [p.key, archivedGames.filter(g => inArchivePeriod(g.game_date, p.key)).length])
  );
  const archivedInPeriod = archivedGames.filter(g => inArchivePeriod(g.game_date, archivePeriod));

  // Home: my next game, then this week's games filtered by day, sport and search.
  const days = useMemo(() => istDays(7), []);
  const live = (g: Game) => g.status !== 'cancelled' && g.status !== 'completed' && !g.is_archived && gameEndMs(g) > Date.now();
  const byStart = (a: Game, b: Game) => gameStartMs(a) - gameStartMs(b);
  const nextGame = games.filter(g => live(g) && myStatus(g, user?.id)).sort(byStart)[0];
  const weekGames = games.filter(g => live(g) && g.game_date >= days[0].ymd && g.game_date <= days[6].ymd);
  const sports = Array.from(new Set(weekGames.map(g => g.sport_type))).filter(Boolean);
  const q = query.trim().toLowerCase();
  const homeGames = weekGames
    .filter(g => (!day || g.game_date === day) && (sport === 'all' || g.sport_type === sport)
      && (!q || `${g.title} ${g.ground_name}`.toLowerCase().includes(q)))
    .sort(byStart);
  const sportName = (s: string) => (s === 'soccer' ? 'Football' : sportLabel(s));

  const draftCorner = (g: Game) => canDeleteDraft(g) ? (
    <button type="button" onClick={e => deleteDraft(e, g)} aria-label="Delete draft" title="Delete draft"
      data-testid="delete-draft" className="flex h-9 w-9 items-center justify-center rounded-xl text-danger hover:bg-[#FEECEB]">
      <Trash2 size={16} />
    </button>
  ) : undefined;

  const grid = 'grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 xl:gap-4';
  const skeletons = <div className={grid}>{[0, 1, 2].map(i => <GameCardSkeleton key={i} />)}</div>;
  const empty = (text: string, action?: ReactNode) => (
    <div className="flex flex-col items-center gap-3 rounded-[20px] border border-dashed border-[#CBD3CB] bg-white px-6 py-10 text-center" data-testid="empty-state">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#EAF4EC] text-brand-deep"><CalendarDays size={22} /></div>
      <p className="text-[15px] font-semibold">{text}</p>
      {action}
    </div>
  );
  const primaryBtn = 'inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-brand px-4 text-sm font-bold text-white transition-colors hover:bg-brand-dark active:scale-[0.99]';
  const outlineBtn = 'inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-[#DDE3DD] bg-white px-4 text-sm font-bold text-ink hover:bg-canvas';

  const bell = (cls = '') => (
    <button type="button" aria-label="Notifications" onClick={() => onNavigate('notifications')} data-testid="home-bell"
      className={`relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[#DDE3DD] bg-white hover:bg-canvas ${cls}`}>
      <Bell size={20} />
      {shellUnread > 0 && <span className="absolute right-1.5 top-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-danger px-1 text-[11px] font-bold text-white">{shellUnread > 99 ? '99+' : shellUnread}</span>}
    </button>
  );

  // ---------- Notifications ----------
  if (view === 'notifications') {
    return (
      <PageBody className="max-w-[760px]">
        <div className="mb-4 flex items-center gap-2">
          <h1 className="flex-1 font-display text-2xl font-bold">Notifications</h1>
          {notifications.length > 0 && (
            <>
              <button type="button" onClick={handleMarkAllRead} disabled={unreadCount === 0}
                className="h-11 rounded-xl px-3 text-sm font-semibold text-brand-dark hover:bg-white disabled:text-muted">Mark all read</button>
              <button type="button" onClick={handleDeleteAll} data-testid="notif-delete-all" aria-label="Delete all notifications" title="Delete all notifications"
                className="flex h-11 w-11 items-center justify-center rounded-xl text-danger hover:bg-[#FEECEB]"><Trash2 size={18} /></button>
            </>
          )}
        </div>
        {notifications.length > 0 && <p className="mb-3 text-xs text-muted">Swipe left on a notification to mark it read or delete it.</p>}
        {!loaded && <div className="space-y-2">{[0, 1, 2, 3].map(i => <div key={i} className="h-16 animate-pulse rounded-2xl bg-white" />)}</div>}
        {loaded && notifications.length === 0 && (
          <div className="flex flex-col items-center gap-3 rounded-[20px] border border-dashed border-[#CBD3CB] bg-white px-6 py-10 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#EAF4EC] text-brand-deep"><Inbox size={22} /></div>
            <p className="text-[15px] font-semibold">No notifications yet</p>
            <button type="button" className={outlineBtn} onClick={() => onNavigate('notification-settings')}>Alert settings</button>
          </div>
        )}
        <div className="space-y-2">
          {notifications.map(notif => (
            <SwipeRow key={notif.id} open={swipedId === notif.id}
              onOpenChange={o => setSwipedId(o ? notif.id : null)}
              actions={<>
                <button type="button" data-testid="notif-mark-read" disabled={notif.is_read}
                  onClick={() => { markOneRead(notif); setSwipedId(null); }}
                  className="flex flex-1 flex-col items-center justify-center gap-0.5 bg-brand text-[11px] text-white disabled:bg-gray-300">
                  <Check size={18} /> {notif.is_read ? 'Read' : 'Mark read'}
                </button>
                <button type="button" data-testid="notif-delete" onClick={() => deleteOne(notif)}
                  className="flex flex-1 flex-col items-center justify-center gap-0.5 bg-danger text-[11px] text-white">
                  <Trash2 size={18} /> Delete
                </button>
              </>}>
              <div data-testid="notif-card" onClick={() => openNotification(notif)}
                className={`flex items-start gap-3 rounded-2xl border bg-white p-3.5 ${!notif.is_read ? 'border-[#BFE5CC] bg-[#F4FBF6]' : 'border-line'} ${notif.link || !notif.is_read ? 'cursor-pointer' : ''}`}>
                <div className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${!notif.is_read ? 'bg-brand text-white' : 'bg-[#EAF4EC] text-brand-deep'}`}>
                  {notif.sport_type ? <BallIcon size={18} /> : <Bell size={16} />}
                </div>
                <div className="min-w-0 flex-1">
                  {notif.game_id && /(Join now!?|Confirm now|Open game|Cancel game\?)$/.test(notif.message) ? (
                    <p className="text-sm text-ink">
                      {highlightGameNames(notif.message.replace(/(Join now!?|Confirm now|Open game|Cancel game\?)$/, ''), notif.game_names)}
                      <button type="button" className="font-semibold text-brand-dark underline"
                        onClick={(e) => {
                          e.stopPropagation(); markOneRead(notif);
                          if (/Cancel game\?$/.test(notif.message) && notif.game_id) { sessionStorage.setItem('open_cancel_game', String(notif.game_id)); onNavigate('game-detail', notif.game_id); }
                          else openFromNotification(notif);
                        }}
                        data-testid="notif-join">
                        {/Confirm now$/.test(notif.message) ? 'Confirm now' : /Open game$/.test(notif.message) ? 'Open game' : /Cancel game\?$/.test(notif.message) ? 'Cancel game?' : 'Join now!'}
                      </button>
                    </p>
                  ) : (
                    <p className="text-sm text-ink">{highlightGameNames(notif.message, notif.game_names)}</p>
                  )}
                  <p className="mt-1 text-xs text-muted">{new Date(notif.created_at).toLocaleString()}</p>
                </div>
              </div>
            </SwipeRow>
          ))}
        </div>
      </PageBody>
    );
  }

  // ---------- Games ----------
  if (view === 'games') {
    return (
      <PageBody>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <h1 className="flex-1 font-display text-2xl font-bold">Games</h1>
          {canCreate && <button type="button" className={primaryBtn} onClick={() => onNavigate('create-game')} data-testid="games-create"><Plus size={18} /> Create game</button>}
          <button type="button" className={outlineBtn} onClick={() => onNavigate('game-search')}><Search size={16} /> Find games</button>
        </div>
        <div className="mb-4 inline-flex rounded-xl border border-line bg-white p-1" role="tablist">
          {(['games', 'archived'] as const).map(t => (
            <button key={t} type="button" role="tab" aria-selected={gamesTab === t} onClick={() => setGamesTab(t)} data-testid={`games-tab-${t}`}
              className={`h-10 rounded-lg px-4 text-sm font-semibold ${gamesTab === t ? 'bg-brand-deep text-white' : 'text-muted hover:text-ink'}`}>
              {t === 'games' ? 'Games' : `Archived${archivedGames.length ? ` (${archivedGames.length})` : ''}`}
            </button>
          ))}
        </div>

        {gamesTab === 'games' ? (
          <>
            <div className="mb-4 flex items-center gap-2 overflow-x-auto pb-1" data-testid="games-filter">
              {GAME_VIEWS.map(v => {
                const n = viewGames(v.key).length;
                return (
                  <button key={v.key} type="button" title={v.title} aria-pressed={gamesFilter.view === v.key} data-testid={`games-view-${v.key}`}
                    onClick={() => saveGamesFilter({ ...gamesFilter, view: v.key })} className={chip(gamesFilter.view === v.key)}>
                    {v.label}{n && gamesFilter.view === v.key ? ` (${n})` : ''}
                  </button>
                );
              })}
              <button type="button" title={gamesFilter.cancelled ? 'Hide cancelled games' : 'Show cancelled games too'}
                aria-pressed={gamesFilter.cancelled} data-testid="games-include-cancelled"
                onClick={() => saveGamesFilter({ ...gamesFilter, cancelled: !gamesFilter.cancelled })}
                className={`ml-auto inline-flex h-9 shrink-0 items-center gap-1 rounded-full border px-3.5 text-[13px] font-semibold ${gamesFilter.cancelled ? 'border-[#F5B4AE] bg-[#FEECEB] text-[#B42318]' : 'border-dashed border-[#CBD3CB] bg-white text-muted hover:bg-canvas'}`}>
                {gamesFilter.cancelled ? <Check size={14} /> : <Plus size={14} />}Cancelled
              </button>
            </div>
            {!loaded ? skeletons : activeGames.length === 0 ? empty('No games in this view',
              canCreate ? <button type="button" className={primaryBtn} onClick={() => onNavigate('create-game')}><Plus size={18} /> Create game</button>
                : <button type="button" className={outlineBtn} onClick={() => onNavigate('game-search')}>Find games</button>) : (
              <div className={grid}>
                {activeGames.map(g => <GameCard key={g.id} game={g} userId={user?.id} currency={currency} onOpen={join => openGame(g, join)} corner={draftCorner(g)} />)}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="mb-4 flex gap-2 overflow-x-auto pb-1">
              {ARCHIVE_PERIODS.map(p => (
                <button key={p.key} type="button" onClick={() => setArchivePeriod(p.key)} className={chip(archivePeriod === p.key)}>
                  {p.label}{archiveCounts[p.key] ? ` (${archiveCounts[p.key]})` : ''}
                </button>
              ))}
            </div>
            {archivedInPeriod.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-[20px] border border-dashed border-[#CBD3CB] bg-white px-6 py-10 text-center text-sm text-muted">
                <Archive size={22} className="text-[#8A958E]" />
                No archived games in this period. Games move here automatically once they're over.
              </div>
            ) : (
              <div className={grid}>
                {archivedInPeriod.map(g => <GameCard key={g.id} game={g} userId={user?.id} currency={currency} archived onOpen={() => openGame(g, false)} />)}
              </div>
            )}
          </>
        )}
      </PageBody>
    );
  }

  // ---------- Home ----------
  const mine = nextGame ? myStatus(nextGame, user?.id) : null;
  const n = nextGame?.selected_players.length || 0;
  const max = nextGame?.max_players || 0;
  const left = Math.max(0, max - n);
  const due = nextGame && nextGame.status !== 'cancelled'
    ? `${formatMoney(nextGame.cost_per_person, nextGame.currency || currency)} ${nextGame.payment_timing === 'before' ? 'to pay now' : 'after game'}` : '';
  const turf = 'repeating-linear-gradient(90deg, #1B6B3A 0 28px, #17603A 28px 56px)';

  return (
    <PageBody className="flex flex-col gap-6">
      {/* Phone: avatar + greeting + bell */}
      <div className="flex items-center justify-between md:hidden">
        <button type="button" onClick={() => onNavigate('me')} className="flex items-center gap-3 text-left" data-testid="home-me">
          <Avatar name={name} pic={user?.profile_pic} />
          <span className="flex flex-col gap-0.5">
            <span className="text-[13px] text-muted">{istGreeting()}</span>
            <span className="font-display text-xl font-bold">{user?.first_name || name}</span>
          </span>
        </button>
        {bell()}
      </div>
      {/* Tablet and desktop: date + greeting, search, bell, create */}
      <div className="hidden items-center gap-3 md:flex">
        <div className="min-w-0 flex-1">
          <p className="text-[13px] text-muted">{istLongDate()}</p>
          <h1 className="truncate font-display text-[28px] font-bold leading-tight">{istGreeting()}, {user?.first_name || name}</h1>
        </div>
        <label className="relative hidden w-[260px] lg:block">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search games or grounds" data-testid="home-search"
            className="h-11 w-full rounded-xl border border-[#DDE3DD] bg-white pl-9 pr-3 text-sm outline-none focus:border-brand" />
        </label>
        {bell('hidden xl:flex')}
        {canCreate && <button type="button" className={primaryBtn} onClick={() => onNavigate('create-game')} data-testid="home-create"><Plus size={18} /> Create game</button>}
      </div>

      {/* Your next game */}
      {!loaded ? (
        <div className="h-[260px] animate-pulse rounded-3xl bg-[#DCE5DE] md:h-[150px]" />
      ) : nextGame ? (
        <div className="overflow-hidden rounded-3xl bg-brand-deep text-white shadow-[0_8px_24px_rgba(15,61,36,0.25)] md:grid md:grid-cols-[minmax(180px,30%)_1fr_minmax(220px,28%)]" data-testid="next-game">
          <div className="relative h-24 md:h-auto md:min-h-[150px]" style={{ background: turf }}>
            <div className="absolute left-1/2 top-1/2 h-[68px] w-[68px] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white/55 md:h-[90px] md:w-[90px]" />
            <div className="absolute inset-y-0 left-1/2 w-0.5 bg-white/55" />
            <span className="absolute left-4 top-3.5 rounded-full bg-brand-lime px-2.5 py-1 text-xs font-bold text-ink">YOUR NEXT GAME</span>
            <span className="absolute right-4 top-3.5 rounded-full bg-[rgba(15,26,20,0.65)] px-2.5 py-1 text-xs font-semibold md:hidden">{startsIn(nextGame)}</span>
          </div>
          <div className="flex flex-col gap-3 px-[18px] pb-4 pt-4 md:justify-center md:px-6">
            <div className="flex flex-col gap-1">
              <span className="font-display text-[22px] font-bold md:text-2xl">{nextGame.title || nextGame.ground_name}</span>
              <span className="text-sm text-[#CFE3D6]">{gameWhen(nextGame)}<span className="hidden md:inline"> · {startsIn(nextGame)}</span></span>
              <span className="text-sm text-[#CFE3D6]">{nextGame.ground_name}{nextGame.sport_type ? ` · ${sportName(nextGame.sport_type)}` : ''}</span>
            </div>
            <div className="flex flex-wrap gap-2">
              <span className={`rounded-full px-2.5 py-1.5 text-xs font-semibold ${mine === 'Waitlist' ? 'bg-wait' : mine === 'Tentative' ? 'bg-[#B7791F]' : 'bg-[#1F8A4C]'}`} data-testid="next-status">{mine}</span>
              {due && <span className="rounded-full bg-white/10 px-2.5 py-1.5 text-xs font-semibold">{due}</span>}
            </div>
          </div>
          <div className="flex flex-col gap-3 px-[18px] pb-[18px] md:justify-center md:border-l md:border-white/10 md:px-6 md:py-5">
            <div className="flex flex-col gap-1.5">
              <div className="flex justify-between text-[13px]"><span className="text-[#CFE3D6]">{n} of {max} spots filled</span><span className="font-semibold">{left} left</span></div>
              <div className="h-1.5 rounded-full bg-white/20"><div className="h-1.5 rounded-full bg-brand-lime" style={{ width: `${max ? Math.min(100, (n / max) * 100) : 0}%` }} /></div>
            </div>
            <button type="button" onClick={() => openGame(nextGame, false)} data-testid="next-view"
              className="h-11 rounded-xl bg-white px-4 text-sm font-bold text-brand-deep transition-colors hover:bg-[#EAF4EC] active:scale-[0.99]">View game</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-start gap-3 rounded-3xl bg-brand-deep p-5 text-white md:flex-row md:items-center" data-testid="next-game-empty">
          <div className="flex-1">
            <span className="rounded-full bg-brand-lime px-2.5 py-1 text-xs font-bold text-ink">YOUR NEXT GAME</span>
            <p className="mt-3 font-display text-xl font-bold">You're not in a game yet</p>
            <p className="text-sm text-[#CFE3D6]">Join one of this week's games below.</p>
          </div>
          <button type="button" onClick={() => onNavigate('game-search')} className="h-11 rounded-xl bg-white px-4 text-sm font-bold text-brand-deep">Find games</button>
        </div>
      )}

      {/* This week: date strip + sport chips */}
      <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex flex-col gap-3">
          <span className="xl:hidden"><H2>This week</H2></span>
          <div className="flex gap-2" data-testid="date-strip">
            {days.map((d, i) => {
              const on = day === d.ymd;
              return (
                <button key={d.ymd} type="button" aria-pressed={on} onClick={() => setDay(on ? null : d.ymd)} data-testid={`day-${d.ymd}`}
                  className={`flex h-[60px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-[14px] border transition-colors active:scale-[0.98] xl:w-[52px] xl:flex-none ${on ? 'border-brand-deep bg-brand-deep text-white' : 'border-[#DDE3DD] bg-white text-ink hover:bg-canvas'} ${i === 0 && !on ? 'ring-1 ring-inset ring-brand/40' : ''}`}>
                  <span className="text-[11px] font-semibold">{d.dow}</span>
                  <span className="text-[17px] font-bold">{d.num}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="flex gap-2 overflow-x-auto pb-0.5" data-testid="sport-chips">
          {['all', ...sports].map(s => (
            <button key={s} type="button" aria-pressed={sport === s} onClick={() => setSport(s)} className={chip(sport === s)}>
              {s === 'all' ? 'All' : sportName(s)}
            </button>
          ))}
        </div>
      </div>

      {isReceiver && receiverGames.length > 0 && (
        <div className="rounded-[20px] border border-line bg-white p-4 shadow-soft" data-testid="receiver-games">
          <h2 className="mb-2 flex items-center gap-2 font-display font-bold"><Wallet size={16} /> Payments to my wallet</h2>
          <div className="grid gap-2 md:grid-cols-2">
            {receiverGames.map(g => (
              <button key={g.id} type="button" onClick={() => onNavigate('game-detail', g.id)} data-testid="receiver-game"
                className="w-full rounded-xl border border-line p-3 text-left hover:bg-canvas">
                <div className="flex justify-between gap-2">
                  <span className="truncate text-sm font-semibold">{g.series_name || g.title}</span>
                  <span className="shrink-0 text-xs text-muted">{g.game_date}</span>
                </div>
                <div className="mt-0.5 text-xs text-muted">
                  {g.nick_name} · Paid {formatMoney(Math.round(g.paid), g.currency)} of {formatMoney(Math.round(g.owed), g.currency)} · Confirmed {formatMoney(Math.round(g.confirmed), g.currency)}
                </div>
                <div className="mt-1 flex flex-wrap gap-1 text-[10px] font-semibold">
                  {g.to_confirm > 0 && <span className="rounded-full bg-[#FFF1DC] px-2 py-0.5 text-[#8A4B00]">{g.to_confirm} to confirm</span>}
                  {g.status === 'completed' && g.unpaid > 0 && <span className="rounded-full bg-[#FEECEB] px-2 py-0.5 text-[#B42318]">{g.unpaid} unpaid</span>}
                  {g.status === 'completed' && g.players > 0 && g.to_confirm === 0 && g.unpaid === 0 && <span className="rounded-full bg-[#E3F5EA] px-2 py-0.5 text-[#0E6B35]">Fully settled</span>}
                  {g.status !== 'completed' && <span className="rounded-full border border-line px-2 py-0.5">Upcoming</span>}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between">
          <H2>{day ? `Games on ${days.find(d => d.ymd === day)?.dow.slice(0, 1)}${days.find(d => d.ymd === day)?.dow.slice(1).toLowerCase()} ${days.find(d => d.ymd === day)?.num}` : 'Upcoming games'}</H2>
          <button type="button" onClick={() => onNavigate('games')} className="h-9 text-sm font-semibold text-brand-dark" data-testid="see-all">See all</button>
        </div>
        {!loaded ? skeletons : homeGames.length === 0 ? empty(day ? 'No games on this day' : 'No games this week',
          canCreate ? <button type="button" className={primaryBtn} onClick={() => onNavigate('create-game')}><Plus size={18} /> Create game</button>
            : <button type="button" className={outlineBtn} onClick={() => onNavigate('game-search')}>Find games</button>) : (
          <div className={grid}>
            {homeGames.map(g => <GameCard key={g.id} game={g} userId={user?.id} currency={currency} onOpen={join => openGame(g, join)} corner={draftCorner(g)} />)}
          </div>
        )}
      </div>
    </PageBody>
  );
}
