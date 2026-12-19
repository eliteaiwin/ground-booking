import { useState, useEffect, useRef, Fragment, type ReactNode } from 'react';
import { ArchivedIcon } from '@/components/ArchivedIcon';
import AppLogo from '../components/AppLogo';
import { SportTile } from '@/components/SportTile';
import { maskedPhoneText } from '@/lib/player';
import { formatPhone } from '@/lib/phone';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { api } from '../services/api';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Bell, Plus, Trophy, CreditCard, Users, SlidersHorizontal, MapPin, Shield, Archive, Search, FileText, Calendar, UserCircle, ChevronDown, UserPlus, ArrowRightLeft, Pencil, LogOut, Info, BarChart3, RefreshCw, CalendarDays, Share2, Wallet, Trash2, MessageCircle, Check } from 'lucide-react';
import { SwipeRow } from '@/components/SwipeRow';
import { WhatsNew } from '@/components/WhatsNew';
import { AboutDialog } from '@/components/AboutDialog';
import { ShareDialog } from '@/components/InviteDialog';
import { inviteUrl, installMessage, type AppLinks } from '@/lib/invite';
import ImpersonateDialog from '../components/ImpersonateDialog';
import { impersonatedAccounts, impersonationOwner, switchToImpersonated, backToOwner, type ImpUser } from '../lib/impersonation';
import { formatMoney, currencySymbol } from '@/lib/currency';

interface Game {
  id: number;
  title: string;
  sport_type: string;
  ground_name: string;
  game_date: string;
  game_time: string;
  max_players: number;
  cost_per_person: number;
  currency?: string;
  payment_timing: string;
  status: string;
  is_archived: boolean;
  created_by?: number;
  duration_minutes: number;
  selected_players: { user_id: number; name: string }[];
  waiting_list: { user_id: number; name: string }[];
  player_of_the_day: { name: string; votes: number } | null;
  payment_summary: { total: number; paid: number; pending: number };
}

/** Shows game names inside a notification in light-blue italics. */
function highlightGameNames(text: string, names?: string[]): ReactNode {
  const list = (names || []).filter(Boolean);
  if (!list.length) return text;
  const esc = list.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return text.split(new RegExp(`(${esc.join('|')})`, 'g')).map((part, i) =>
    list.includes(part)
      ? <em key={i} className="italic text-sky-600" data-testid="notif-game-name">{part}</em>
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

const formatNamePhone = (name: string, phone?: string) => {
  const firstName = (name || '').split(' ')[0];
  const masked = maskedPhoneText(phone);
  return masked ? `${firstName} - ${masked}` : firstName;
};

const sportIcon = (type: string) => {
  if (type === 'soccer' || type === 'football') return <span className="text-2xl">&#9917;</span>;
  if (type === 'cricket') return <span className="text-2xl">&#127951;</span>;
  if (type === 'badminton') return <span className="text-2xl">&#127992;</span>;
  if (type === 'basketball') return <span className="text-2xl">&#127936;</span>;
  if (type === 'hockey') return <span className="text-2xl">&#127954;</span>;
  return <span className="text-2xl">&#127941;</span>;
};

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

const statusColor = (status: string, isArchived?: boolean) => {
  if (isArchived) return 'bg-gray-200 text-gray-600';
  switch (status) {
    case 'draft': return 'bg-gray-100 text-gray-700';
    case 'voting_open': return 'bg-green-100 text-green-700';
    case 'in_progress': return 'bg-blue-100 text-blue-700';
    case 'completed': return 'bg-purple-100 text-purple-700';
    default: return 'bg-gray-100 text-gray-700';
  }
};

const statusLabel = (status: string, isArchived?: boolean) => {
  if (isArchived) return 'Archived';
  switch (status) {
    case 'draft': return 'Draft';
    case 'voting_open': return 'Open for Nomination';
    case 'in_progress': return 'Game Started';
    case 'completed': return 'Completed';
    case 'cancelled': return 'Cancelled';
    default: return status;
  }
};

interface Props {
  onNavigate: (page: string, gameId?: number) => void;
}

const roleDisplayNames: Record<string, string> = {
  admin: 'Admin',
  ground_admin: 'Ground Admin',
  ground_management: 'Ground Management',
  payment_receiver: 'Payment Receiver',
  moderator: 'Moderator',
  user: 'User',
  readonly: 'User (Read Only)',
};

const GAME_VIEWS = [
  { key: 'active', label: 'Active', title: 'Games from the last 7 days and the next 7 days' },
  { key: 'upcoming', label: 'Upcoming', title: "Games that haven't finished yet" },
  { key: 'all', label: 'All', title: 'Every game not yet archived' },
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
  const start = new Date(`${g.game_date}T${(g.game_time || '00:00').slice(0, 5)}`).getTime();
  const now = Date.now();
  if (view === 'upcoming') return g.status !== 'completed' && start + (g.duration_minutes || 0) * 60000 > now;
  return start >= now - WEEK_MS && start <= now + WEEK_MS;
};

interface ReceiverGame {
  id: number; title: string; series_name: string; game_date: string; status: string; nick_name: string; currency: string;
  players: number; owed: number; paid: number; confirmed: number; to_confirm: number; unpaid: number;
}

export default function Dashboard({ onNavigate }: Props) {
  const { user, logout, isAdmin, isModerator, isGroundManagement, isReceiver, isReadOnly, isGroundAdmin, activeRole, switchRole, storedAccounts, switchAccount } = useAuth();
  const { activeTheme } = useTheme();
  const [games, setGames] = useState<Game[]>([]);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [activeTab, setActiveTab] = useState('games');
  const [archivePeriod, setArchivePeriod] = useState<ArchivePeriod>('week');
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
  const [showAbout, setShowAbout] = useState(false);
  const [showRefer, setShowRefer] = useState(false);
  const [appLinks, setAppLinks] = useState<AppLinks | null>(null);
  useEffect(() => {
    if (showRefer && !appLinks) api.getAppLinks().then(setAppLinks).catch(() => setAppLinks({ play_store_url: '', app_store_url: '' }));
  }, [showRefer, appLinks]);
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [receiverGames, setReceiverGames] = useState<ReceiverGame[]>([]);
  useEffect(() => {
    if (isReceiver) api.myReceiverGames().then(setReceiverGames).catch(() => setReceiverGames([]));
  }, [isReceiver]);
  const [showSwitchUser, setShowSwitchUser] = useState(false);
  const [showImpersonate, setShowImpersonate] = useState(false);
  const [showImpMenu, setShowImpMenu] = useState(false);
  const [who, setWho] = useState<{ user: ImpUser | null; impersonator: ImpUser | null; can_impersonate?: boolean } | null>(null);
  useEffect(() => { api.impersonationWhoami().then(setWho).catch(() => {}); }, [user?.id]);
  const impAccounts = impersonatedAccounts();
  const impOwner = impersonationOwner();
  const [showSwitchRole, setShowSwitchRole] = useState(false);

  const currency = currencySymbol(user?.currency);
  const otherAccounts = storedAccounts.filter(a => a.userId !== user?.id);

  useEffect(() => {
    loadData();
  }, [activeRole]);

  const showChat = !isReadOnly && activeRole !== 'ground_management';
  // A brand-new player (no ground joined, no game played) has nothing to show in Payments or Hall of Fame yet.
  const [hasGround, setHasGround] = useState(true);
  const staff = isAdmin || isModerator || isGroundAdmin || isGroundManagement || isReceiver;
  useEffect(() => {
    if (staff) { setHasGround(true); return; }
    api.getMyGroundsForNotifications().then((g: unknown[]) => setHasGround(g.length > 0)).catch(() => setHasGround(true));
  }, [staff, user?.id]);
  const [chatUnread, setChatUnread] = useState(0);
  useEffect(() => {
    if (!showChat) return;
    const load = () => api.getChatUnread().then(r => setChatUnread(r.total)).catch(() => {});
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [showChat]);

  const tabsRef = useRef<HTMLDivElement>(null);
  const showNotifications = () => {
    setActiveTab('notifications');
    requestAnimationFrame(() => tabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const loadData = async () => {
    try {
      const [gamesData, notifsData] = await Promise.all([
        api.listGames(),
        api.getNotifications(),
      ]);
      setGames(gamesData);
      setNotifications(notifsData);
      setUnreadCount(notifsData.filter((n: Notification) => !n.is_read).length);
    } catch (err) {
      console.error('Failed to load data:', err);
    }
  };

  const handleMarkAllRead = async () => {
    await api.markAllRead();
    setNotifications(notifications.map(n => ({ ...n, is_read: true })));
    setUnreadCount(0);
  };

  const [swipedId, setSwipedId] = useState<number | null>(null);
  const deleteOne = (n: Notification) => {
    api.deleteNotification(n.id).catch(() => {});
    setNotifications(prev => prev.filter(x => x.id !== n.id));
    if (!n.is_read) setUnreadCount(c => Math.max(0, c - 1));
    setSwipedId(null);
  };
  const handleDeleteAll = async () => {
    if (!window.confirm(`Delete all ${notifications.length} notifications? This can't be undone.`)) return;
    await api.deleteAllNotifications();
    setNotifications([]);
    setUnreadCount(0);
  };

  const markOneRead = (n: Notification) => {
    if (n.is_read) return;
    api.markRead(n.id).catch(() => {});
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
      window.alert('Too late! This game has already started or is no longer open for nomination.');
      return;
    }
    onNavigate('game-detail', n.game_id);
  };

  const viewGames = (view: GamesView) =>
    games.filter(g => inGamesView(g, view) && (gamesFilter.cancelled || g.status !== 'cancelled'));
  const activeGames = viewGames(gamesFilter.view);
  const archivedGames = games.filter(g => g.is_archived && g.status !== 'draft');
  const canDeleteDraft = (g: Game) => g.status === 'draft' && (isAdmin || g.created_by === user?.id);
  const deleteDraft = (e: { stopPropagation: () => void }, g: Game) => {
    e.stopPropagation();
    api.deleteGame(g.id).then(() => setGames(prev => prev.filter(x => x.id !== g.id))).catch(err => alert(err.message));
  };
  const archiveCounts: Record<string, number> = Object.fromEntries(
    ARCHIVE_PERIODS.map(p => [p.key, archivedGames.filter(g => inArchivePeriod(g.game_date, p.key)).length])
  );
  const archivedInPeriod = archivedGames.filter(g => inArchivePeriod(g.game_date, archivePeriod));

  return (
    <div className="min-h-screen bg-gray-50">
      {showAbout && <AboutDialog onClose={() => setShowAbout(false)} />}
      {showImpersonate && <ImpersonateDialog onClose={() => setShowImpersonate(false)} />}
      {showRefer && <ShareDialog title="Refer a friend" onClose={() => setShowRefer(false)}
        tabs={[{ key: 'install', label: 'Install app', text: installMessage(appLinks, inviteUrl(user?.id)), qrUrl: inviteUrl(user?.id) }]} />}
      <header className="text-white shadow-lg" style={{ backgroundColor: activeTheme.header_bg }}>
        <div className="max-w-lg mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2 min-w-0">
            <button type="button" aria-label="About" data-testid="about-logo" onClick={() => setShowAbout(true)}><AppLogo size={36} /></button>
            <div className="flex flex-col leading-tight min-w-0">
              <h1 className="text-lg font-bold whitespace-nowrap"><span className="text-red-600">Elite</span> Turf Booking<sup className="ml-0.5 align-super"><WhatsNew /></sup></h1>
              {who?.user && (
                <div className="text-[11px] opacity-90 truncate" data-testid="header-who">
                  <span className="font-semibold">{who.user.name.split(' ')[0]} ({activeRole ? (activeRole === 'admin' && who.user.role === 'Super Admin' ? 'Super Admin' : roleDisplayNames[activeRole] || activeRole) : who.user.role})</span>
                  {who.impersonator && <span> by {who.impersonator.name.split(' ')[0]} ({who.impersonator.role})</span>}
                </div>
              )}
            </div>
          </div>
          <div className="flex flex-col items-center shrink-0" data-testid="header-icons">
            <div className="flex items-center">
            {showChat && chatUnread > 0 && (
              <button onClick={() => onNavigate('chat')} className="relative p-1.5 rounded-full hover:opacity-80" aria-label="New chat messages" data-testid="header-chat">
                <MessageCircle size={22} />
                <span className="absolute -top-1 -right-1 bg-green-600 text-white text-xs rounded-full min-w-5 h-5 px-1 flex items-center justify-center">
                  {chatUnread > 99 ? '99+' : chatUnread}
                </span>
              </button>
            )}
            <button
              onClick={showNotifications}
              className="relative flex items-center gap-1 p-1.5 rounded-full hover:opacity-80"
            >
              <Bell size={22} />
              <span className="w-[14px]" aria-hidden />
              {unreadCount > 0 && (
                <span className="absolute -top-1 right-3 bg-red-500 text-white text-xs rounded-full w-5 h-5 flex items-center justify-center">
                  {unreadCount}
                </span>
              )}
            </button>
            </div>
            <div className="relative">
              <button
                onClick={() => { setShowUserMenu(!showUserMenu); setShowSwitchUser(false); }}
                className="flex items-center gap-1 p-1.5 rounded-full hover:opacity-80"
                aria-label="Account menu"
              >
                {user?.profile_pic
                  ? <img src={api.getProfilePicUrl(user.profile_pic)} alt="" className="w-7 h-7 rounded-full object-cover border-2 border-white/80" data-testid="header-avatar" />
                  : <UserCircle size={22} />}
                <ChevronDown size={14} />
              </button>

              {/* User Menu Dropdown */}
              {showUserMenu && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => { setShowUserMenu(false); setShowSwitchUser(false); setShowSwitchRole(false); }} />
                  <div className="absolute right-0 top-full mt-1 w-64 bg-white rounded-xl shadow-xl border z-50 overflow-hidden">
                    {/* Current user header */}
                    <div className="px-4 py-3 bg-gray-50 border-b">
                      <div className="flex items-center gap-2">
                        {user?.profile_pic ? (
                          <img src={api.getProfilePicUrl(user.profile_pic)} alt="" className="w-8 h-8 rounded-full object-cover" />
                        ) : (
                          <div className="w-8 h-8 rounded-full text-white flex items-center justify-center text-sm font-bold" style={{ backgroundColor: activeTheme.primary_color }}>
                            {user?.first_name?.charAt(0).toUpperCase() || 'U'}
                          </div>
                        )}
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold text-gray-800 truncate" data-testid="menu-user">
                            {`${user?.first_name || ''} ${user?.last_name || ''}`.trim() || user?.name || 'User'}
                          </p>
                          <p className="text-xs text-gray-600 truncate">
                            {(localStorage.getItem('login_via') === 'email' || !user?.phone) ? (user?.email || formatPhone(user?.phone)) : formatPhone(user?.phone)}
                          </p>
                        </div>
                      </div>
                      {activeRole && (
                        <p className="text-xs text-gray-700 mt-1" data-testid="menu-role">
                          Role: <span className="font-semibold">{roleDisplayNames[activeRole] || activeRole}</span>
                        </p>
                      )}
                    </div>

                    {/* Menu items */}
                    <div className="py-1">
                      <button
                        onClick={() => { setShowUserMenu(false); onNavigate('profile'); }}
                        className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                      >
                        <Pencil size={16} className="text-gray-400" />
                        Edit Profile
                      </button>

                      {/* Switch Role option */}
                      {user && user.roles.length > 1 && (
                        <button
                          onClick={() => { setShowSwitchRole(!showSwitchRole); setShowSwitchUser(false); }}
                          className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                        >
                          <RefreshCw size={16} className="text-gray-400" />
                          Switch Role
                          <ChevronDown size={14} className={`ml-auto text-gray-400 transition-transform ${showSwitchRole ? 'rotate-180' : ''}`} />
                        </button>
                      )}

                      {/* Switch Role submenu */}
                      {showSwitchRole && user && user.roles.length > 1 && (
                        <div className="bg-gray-50 border-y">
                          {user.roles.map(role => (
                            <button
                              key={role}
                              onClick={() => {
                                switchRole(role);
                                setShowSwitchRole(false);
                                setShowUserMenu(false);
                              }}
                              className={`w-full flex items-center gap-3 px-6 py-2 text-sm transition-colors ${role === activeRole ? 'font-medium' : 'hover:bg-gray-100 text-gray-700'}`}
                              style={role === activeRole ? { backgroundColor: `${activeTheme.primary_color}15`, color: activeTheme.primary_color } : undefined}
                            >
                              <div className={`w-2 h-2 rounded-full ${role === activeRole ? '' : 'bg-gray-300'}`} style={role === activeRole ? { backgroundColor: activeTheme.primary_color } : undefined} />
                              {roleDisplayNames[role] || role}
                              {role === activeRole && <span className="ml-auto text-xs" style={{ color: activeTheme.primary_color }}>(Active)</span>}
                            </button>
                          ))}
                        </div>
                      )}

                      {otherAccounts.length > 0 && (
                        <button
                          onClick={() => { setShowSwitchUser(!showSwitchUser); setShowSwitchRole(false); }}
                          className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                        >
                          <ArrowRightLeft size={16} className="text-gray-400" />
                          Switch User
                          <ChevronDown size={14} className={`ml-auto text-gray-400 transition-transform ${showSwitchUser ? 'rotate-180' : ''}`} />
                        </button>
                      )}

                      {/* Switch User submenu */}
                      {showSwitchUser && otherAccounts.length > 0 && (
                        <div className="bg-gray-50 border-y">
                          {otherAccounts.map(account => (
                            <button
                              key={account.userId}
                              onClick={async () => {
                                setShowUserMenu(false);
                                setShowSwitchUser(false);
                                await switchAccount(account.userId);
                              }}
                              className="w-full flex items-center gap-3 px-6 py-2 text-sm hover:bg-gray-100 transition-colors"
                            >
                              <div className="w-7 h-7 rounded-full bg-blue-500 text-white flex items-center justify-center text-xs font-bold">
                                {account.name.charAt(0).toUpperCase()}
                              </div>
                              <div className="flex-1 min-w-0 text-left">
                                <p className="text-sm text-gray-800 truncate">{formatNamePhone(account.name, account.phone)}</p>
                              </div>
                              <div className="flex gap-0.5">
                                {account.roles.map(r => (
                                  <span key={r} className="text-xs bg-gray-200 px-1 rounded capitalize">{r}</span>
                                ))}
                              </div>
                            </button>
                          ))}
                        </div>
                      )}

                      {impAccounts.length === 0 ? (who?.can_impersonate && (
                        <button
                          onClick={() => { setShowUserMenu(false); setShowImpersonate(true); }}
                          className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                          data-testid="menu-impersonate"
                        >
                          <UserPlus size={16} className="text-gray-400" />
                          Impersonate User
                        </button>
                      )) : (
                        <>
                          <button
                            onClick={() => setShowImpMenu(o => !o)}
                            className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                            data-testid="menu-switch-user"
                          >
                            <ArrowRightLeft size={16} className="text-gray-400" />
                            Switch User
                            <ChevronDown size={14} className={`ml-auto text-gray-400 transition-transform ${showImpMenu ? 'rotate-180' : ''}`} />
                          </button>
                          {showImpMenu && (
                            <div className="bg-gray-50 border-y">
                              <button onClick={() => { setShowUserMenu(false); setShowImpersonate(true); }}
                                className="w-full flex items-center gap-3 px-6 py-2 text-sm text-gray-700 hover:bg-gray-100">
                                <UserPlus size={14} className="text-gray-400" /> Impersonate new User
                              </button>
                              {impOwner && (
                                <button onClick={backToOwner} disabled={!who?.impersonator}
                                  className="w-full flex items-center gap-3 px-6 py-2 text-sm hover:bg-gray-100 text-gray-700">
                                  {impOwner.name} ({impOwner.role}){!who?.impersonator && <span className="ml-auto text-xs text-green-700">(You, active)</span>}
                                </button>
                              )}
                              {impAccounts.map(a => (
                                <button key={a.id} onClick={() => switchToImpersonated(a.id)} disabled={who?.user?.id === a.id}
                                  className="w-full flex items-center gap-3 px-6 py-2 text-sm hover:bg-gray-100 text-gray-700">
                                  {a.name} ({a.role}){who?.user?.id === a.id && <span className="ml-auto text-xs text-green-700">(Active)</span>}
                                </button>
                              ))}
                            </div>
                          )}
                        </>
                      )}

                      <button
                        onClick={() => { setShowUserMenu(false); setShowRefer(true); }}
                        className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                        data-testid="refer-friend"
                      >
                        <Share2 size={16} className="text-gray-400" />
                        Refer a friend
                      </button>

                      <button
                        onClick={() => { setShowUserMenu(false); setShowAbout(true); }}
                        className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                      >
                        <Info size={16} className="text-gray-400" />
                        About
                      </button>

                      <div className="border-t my-1" />

                      <button
                        onClick={() => { setShowUserMenu(false); logout(); }}
                        className="w-full flex items-center gap-3 px-4 py-2.5 text-sm text-red-600 hover:bg-red-50 transition-colors"
                      >
                        <LogOut size={16} />
                        Logout
                      </button>
                    </div>

                    {/* Account count indicator */}
                    {storedAccounts.length > 1 && (
                      <div className="px-4 py-2 bg-blue-50 border-t text-xs text-blue-600 text-center">
                        {storedAccounts.length} accounts logged in
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </header>

      <div className="max-w-lg mx-auto px-4 py-4">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-xl font-bold text-gray-800">Hey, {user?.first_name || user?.name}!</h2>
            <div className="flex gap-1 mt-1">
              <Badge variant="default" className="text-xs" style={{ backgroundColor: activeTheme.primary_color }}>{roleDisplayNames[activeRole] || activeRole}</Badge>
            </div>
          </div>
          {storedAccounts.length > 1 && (
            <span className="text-xs text-gray-400">{storedAccounts.length} accounts</span>
          )}
        </div>

        {/* Quick Actions */}
        <div className="grid grid-cols-3 gap-3 mb-4">
          {/* Admin/Moderator/Ground Management actions */}
          {(isAdmin || isModerator || isGroundManagement) && (
            <>
              <button
                onClick={() => onNavigate('create-game')}
                className="flex flex-col items-center gap-1 p-3 bg-white rounded-xl shadow-sm hover:shadow-md transition-shadow"
              >
                <div className="w-10 h-10 bg-green-100 rounded-full flex items-center justify-center">
                  <Plus size={20} className="text-green-600" />
                </div>
                <span className="text-xs font-medium text-gray-700">New Game</span>
              </button>
              <button
                onClick={() => onNavigate('create-series')}
                className="flex flex-col items-center gap-1 p-3 bg-white rounded-xl shadow-sm hover:shadow-md transition-shadow"
              >
                <div className="w-10 h-10 bg-green-100 rounded-full flex items-center justify-center">
                  <CalendarDays size={20} className="text-green-600" />
                </div>
                <span className="text-xs font-medium text-gray-700">New Series</span>
              </button>
            </>
          )}
          {!isReadOnly && hasGround && (
            <button
              onClick={() => onNavigate('my-payments')}
              className="flex flex-col items-center gap-1 p-3 bg-white rounded-xl shadow-sm hover:shadow-md transition-shadow"
            >
              <div className="w-10 h-10 bg-blue-100 rounded-full flex items-center justify-center">
                <CreditCard size={20} className="text-blue-600" />
              </div>
              <span className="text-xs font-medium text-gray-700">Payments</span>
            </button>
          )}
          {isAdmin && (
            <button
              onClick={() => onNavigate('admin-summary')}
              className="flex flex-col items-center gap-1 p-3 bg-white rounded-xl shadow-sm hover:shadow-md transition-shadow"
            >
              <div className="w-10 h-10 bg-purple-100 rounded-full flex items-center justify-center">
                <Trophy size={20} className="text-purple-600" />
              </div>
              <span className="text-xs font-medium text-gray-700">Summary</span>
            </button>
          )}
          {(isAdmin || isGroundAdmin) && (
            <button
              onClick={() => onNavigate('manage-users')}
              className="flex flex-col items-center gap-1 p-3 bg-white rounded-xl shadow-sm hover:shadow-md transition-shadow"
            >
              <div className="w-10 h-10 bg-orange-100 rounded-full flex items-center justify-center">
                <Users size={20} className="text-orange-600" />
              </div>
              <span className="text-xs font-medium text-gray-700">Users</span>
            </button>
          )}
          {(isAdmin || isModerator) && (
            <button
              onClick={() => onNavigate('moderator-preferences')}
              className="flex flex-col items-center gap-1 p-3 bg-white rounded-xl shadow-sm hover:shadow-md transition-shadow"
            >
              <div className="w-10 h-10 bg-teal-100 rounded-full flex items-center justify-center">
                <SlidersHorizontal size={20} className="text-teal-600" />
              </div>
              <span className="text-xs font-medium text-gray-700">Preferences</span>
            </button>
          )}
          {(isAdmin || isModerator) && (
            <button
              onClick={() => onNavigate('moderator-screens')}
              className="flex flex-col items-center gap-1 p-3 bg-white rounded-xl shadow-sm hover:shadow-md transition-shadow"
            >
              <div className="w-10 h-10 bg-teal-100 rounded-full flex items-center justify-center">
                <MapPin size={20} className="text-teal-600" />
              </div>
              <span className="text-xs font-medium text-gray-700">Locations</span>
            </button>
          )}
          {isAdmin && (
            <button
              onClick={() => onNavigate('admin-screens')}
              className="flex flex-col items-center gap-1 p-3 bg-white rounded-xl shadow-sm hover:shadow-md transition-shadow"
            >
              <div className="w-10 h-10 bg-purple-100 rounded-full flex items-center justify-center">
                <Shield size={20} className="text-purple-600" />
              </div>
              <span className="text-xs font-medium text-gray-700">Admin</span>
            </button>
          )}
          {/* Ground Management - visible to Ground Management, Moderator, and Admin */}
          {(isGroundManagement || isModerator) && (
            <button
              onClick={() => onNavigate('ground-management')}
              className="flex flex-col items-center gap-1 p-3 bg-white rounded-xl shadow-sm hover:shadow-md transition-shadow"
            >
              <div className="w-10 h-10 bg-amber-100 rounded-full flex items-center justify-center">
                <BarChart3 size={20} className="text-amber-600" />
              </div>
              <span className="text-xs font-medium text-gray-700">Ground Mgmt</span>
            </button>
          )}
          {(isAdmin || isGroundManagement) && (
            <button
              onClick={() => onNavigate('payment-receivers')}
              data-testid="nav-payment-receivers"
              className="flex flex-col items-center gap-1 p-3 bg-white rounded-xl shadow-sm hover:shadow-md transition-shadow"
            >
              <div className="w-10 h-10 bg-green-100 rounded-full flex items-center justify-center">
                <Wallet size={20} className="text-green-600" />
              </div>
              <span className="text-xs font-medium text-gray-700">Receivers</span>
            </button>
          )}
          {showChat && (
            <button
              onClick={() => onNavigate('chat')}
              className="relative flex flex-col items-center gap-1 p-3 bg-white rounded-xl shadow-sm hover:shadow-md transition-shadow"
              data-testid="menu-chat"
            >
              <div className="w-10 h-10 bg-green-100 rounded-full flex items-center justify-center">
                <MessageCircle size={20} className="text-green-600" />
              </div>
              <span className="text-xs font-medium text-gray-700">Chat</span>
              {chatUnread > 0 && (
                <span className="absolute top-1 right-1 bg-green-600 text-white text-[10px] rounded-full min-w-5 h-5 px-1 flex items-center justify-center" data-testid="menu-chat-count">
                  {chatUnread > 99 ? '99+' : chatUnread}
                </span>
              )}
            </button>
          )}
          {/* Hall of Fame - once the player has joined a ground */}
          {hasGround && <button
            onClick={() => onNavigate('hall-of-fame')}
            className="flex flex-col items-center gap-1 p-3 bg-white rounded-xl shadow-sm hover:shadow-md transition-shadow"
          >
            <div className="w-10 h-10 bg-yellow-100 rounded-full flex items-center justify-center">
              <Trophy size={20} className="text-yellow-600" />
            </div>
            <span className="text-xs font-medium text-gray-700">Hall of Fame</span>
          </button>}
          {/* Notification Settings - visible to all */}
          <button
            onClick={() => onNavigate('notification-settings')}
            className="flex flex-col items-center gap-1 p-3 bg-white rounded-xl shadow-sm hover:shadow-md transition-shadow"
          >
            <div className="w-10 h-10 bg-indigo-100 rounded-full flex items-center justify-center">
              <Bell size={20} className="text-indigo-600" />
            </div>
            <span className="text-xs font-medium text-gray-700">Alert Settings</span>
          </button>
          <button
            onClick={() => onNavigate('search-grounds')}
            className="flex flex-col items-center gap-1 p-3 bg-white rounded-xl shadow-sm hover:shadow-md transition-shadow"
          >
            <div className="w-10 h-10 bg-green-100 rounded-full flex items-center justify-center">
              <Search size={20} className="text-green-600" />
            </div>
            <span className="text-xs font-medium text-gray-700">Grounds</span>
          </button>
          <button
            onClick={() => onNavigate('game-search')}
            className="flex flex-col items-center gap-1 p-3 bg-white rounded-xl shadow-sm hover:shadow-md transition-shadow"
          >
            <div className="w-10 h-10 bg-indigo-100 rounded-full flex items-center justify-center">
              <Calendar size={20} className="text-indigo-600" />
            </div>
            <span className="text-xs font-medium text-gray-700">Find Games</span>
          </button>
          {(isAdmin || isModerator) && (
            <button
              onClick={() => onNavigate('backend-settlement')}
              className="flex flex-col items-center gap-1 p-3 bg-white rounded-xl shadow-sm hover:shadow-md transition-shadow"
            >
              <div className="w-10 h-10 bg-purple-100 rounded-full flex items-center justify-center">
                <FileText size={20} className="text-purple-600" />
              </div>
              <span className="text-xs font-medium text-gray-700">Settlement</span>
            </button>
          )}
        </div>

        {isReceiver && (
          <Card className="mb-4" data-testid="receiver-games">
            <CardContent className="p-3 space-y-2">
              <h2 className="font-semibold flex items-center gap-2"><Wallet size={16} /> Payments to my wallet</h2>
              {receiverGames.length === 0 && <p className="text-sm text-gray-500">No games pay to your wallet yet.</p>}
              {receiverGames.map(g => (
                <button key={g.id} type="button" onClick={() => onNavigate('game-detail', g.id)} data-testid="receiver-game"
                  className="w-full text-left p-2 border rounded-lg hover:bg-gray-50">
                  <div className="flex justify-between gap-2">
                    <span className="font-medium text-sm truncate">{g.series_name || g.title}</span>
                    <span className="text-xs text-gray-500 shrink-0">{g.game_date}</span>
                  </div>
                  <div className="text-xs text-gray-600 mt-0.5">
                    {g.nick_name} · Paid {formatMoney(Math.round(g.paid), g.currency)} of {formatMoney(Math.round(g.owed), g.currency)} · Confirmed {formatMoney(Math.round(g.confirmed), g.currency)}
                  </div>
                  <div className="flex flex-wrap gap-1 mt-1">
                    {g.to_confirm > 0 && <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100 text-[10px]">{g.to_confirm} to confirm</Badge>}
                    {g.status === 'completed' && g.unpaid > 0 && <Badge className="bg-red-100 text-red-700 hover:bg-red-100 text-[10px]">{g.unpaid} unpaid</Badge>}
                    {g.status === 'completed' && g.players > 0 && g.to_confirm === 0 && g.unpaid === 0 && <Badge className="bg-green-100 text-green-700 hover:bg-green-100 text-[10px]">Fully settled</Badge>}
                    {g.status !== 'completed' && <Badge variant="outline" className="text-[10px]">Upcoming</Badge>}
                  </div>
                </button>
              ))}
            </CardContent>
          </Card>
        )}

        {/* Tabs */}
        <Tabs ref={tabsRef} value={activeTab} onValueChange={setActiveTab} className="scroll-mt-2">
          <TabsList className="w-full">
            <TabsTrigger value="games" className="flex-1">Games</TabsTrigger>
            <TabsTrigger value="archived" className="flex-1">
              Archived {archivedGames.length > 0 && `(${archivedGames.length})`}
            </TabsTrigger>
            <TabsTrigger value="notifications" className="flex-1">
              Notifs {unreadCount > 0 && `(${unreadCount})`}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="games" className="mt-4 space-y-3">
            <div className="flex items-center gap-2 overflow-x-auto pb-1 -mx-1 px-1" data-testid="games-filter">
              {GAME_VIEWS.map(v => {
                const n = viewGames(v.key).length;
                return (
                  <button
                    key={v.key}
                    type="button"
                    title={v.title}
                    aria-pressed={gamesFilter.view === v.key}
                    data-testid={`games-view-${v.key}`}
                    onClick={() => saveGamesFilter({ ...gamesFilter, view: v.key })}
                    className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${gamesFilter.view === v.key ? 'bg-gray-800 text-white border-gray-800' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-100'}`}
                  >
                    {v.label}{n ? ` (${n})` : ''}
                  </button>
                );
              })}
              <button
                type="button"
                title={gamesFilter.cancelled ? 'Hide cancelled games' : 'Show cancelled games too'}
                aria-pressed={gamesFilter.cancelled}
                data-testid="games-include-cancelled"
                onClick={() => saveGamesFilter({ ...gamesFilter, cancelled: !gamesFilter.cancelled })}
                className={`ml-auto shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-xs font-medium border transition-colors ${gamesFilter.cancelled ? 'bg-red-50 text-red-700 border-red-300' : 'bg-white text-gray-500 border-dashed border-gray-300 hover:bg-gray-100'}`}
              >
                {gamesFilter.cancelled ? <Check size={12} /> : <Plus size={12} />}Cancelled
              </button>
            </div>
            {activeGames.length === 0 && (
              <Card>
                <CardContent className="py-8 text-center text-gray-500">
                  No games in this view. {isAdmin && 'Create one to get started!'}
                </CardContent>
              </Card>
            )}
            {activeGames.map(game => (
              <Card
                key={game.id}
                className="cursor-pointer hover:shadow-md transition-shadow"
                onClick={() => onNavigate('game-detail', game.id)}
              >
                <CardContent className="p-4">
                  <div className="flex items-start gap-3">
                    <SportTile sport={game.sport_type} className="w-10 h-10 mt-1" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <h3 className="font-semibold text-gray-800 truncate">{game.ground_name}</h3>
                        <Badge className={`${statusColor(game.status)} text-xs shrink-0`}>
                          {statusLabel(game.status)}
                        </Badge>
                        {canDeleteDraft(game) && (
                          <button type="button" onClick={e => deleteDraft(e, game)} aria-label="Delete draft" title="Delete draft"
                            data-testid="delete-draft" className="ml-auto p-1 rounded-md text-red-500 hover:bg-red-50">
                            <Trash2 size={16} />
                          </button>
                        )}
                      </div>
                      {game.title && <p className="text-sm text-gray-600 font-medium truncate">{game.title}</p>}
                      <p className="text-sm text-gray-500">
                        {game.game_date} at {game.game_time}
                        {game.duration_minutes > 0 && ` (${game.duration_minutes} mins)`}
                      </p>
                      <div className="flex items-center gap-4 mt-2 text-xs text-gray-500">
                        <span>
                          <Users size={12} className="inline mr-1" />
                          {game.selected_players.length}/{game.max_players} players
                        </span>
                        {game.waiting_list.length > 0 && (
                          <span className="text-orange-500">
                            +{game.waiting_list.length} waiting
                          </span>
                        )}
                        {game.status !== 'cancelled' && <span>{formatMoney(game.cost_per_person, game.currency || currency)}/person</span>}
                      </div>
                      {game.player_of_the_day && (
                        <div className="mt-2 text-xs text-yellow-600 font-medium flex items-center gap-1">
                          <Trophy size={12} />
                          Man of the Match: {game.player_of_the_day.name}
                        </div>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </TabsContent>

          <TabsContent value="archived" className="mt-4 space-y-3">
            <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
              {ARCHIVE_PERIODS.map(p => (
                <button
                  key={p.key}
                  onClick={() => setArchivePeriod(p.key)}
                  className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${archivePeriod === p.key ? 'bg-gray-800 text-white border-gray-800' : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-100'}`}
                >
                  {p.label}{archiveCounts[p.key] ? ` (${archiveCounts[p.key]})` : ''}
                </button>
              ))}
            </div>
            {archivedInPeriod.length === 0 && (
              <Card>
                <CardContent className="py-8 text-center text-gray-500">
                  <Archive size={24} className="mx-auto mb-2 text-gray-400" />
                  No archived games in this period. Games move here automatically once they're over.
                </CardContent>
              </Card>
            )}
            {archivedInPeriod.map(game => (
              <Card
                key={game.id}
                className="cursor-pointer hover:shadow-md transition-shadow opacity-80"
                onClick={() => onNavigate('game-detail', game.id)}
              >
                <CardContent className="p-4">
                  <div className="flex items-start gap-3">
                    <SportTile sport={game.sport_type} className="w-10 h-10 mt-1" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <h3 className="font-semibold text-gray-800 truncate">{game.ground_name}</h3>
                        <ArchivedIcon />
                      </div>
                      {game.title && <p className="text-sm text-gray-600 font-medium truncate">{game.title}</p>}
                      <p className="text-sm text-gray-500">{game.game_date}</p>
                      <div className="flex items-center gap-4 mt-2 text-xs text-gray-500">
                        <span>{game.selected_players.length} players</span>
                        {game.player_of_the_day && (
                          <span className="text-yellow-600 flex items-center gap-1">
                            <Trophy size={10} /> {game.player_of_the_day.name}
                          </span>
                        )}
                        {game.payment_summary.pending > 0 && (
                          <span className="text-red-500">{game.payment_summary.pending} unpaid</span>
                        )}
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </TabsContent>

          <TabsContent value="notifications" className="mt-4 space-y-2">
            {notifications.length > 0 && (
              <div className="flex items-center justify-end gap-1 mb-2">
                <span className="mr-auto text-xs text-gray-400">Swipe left on a notification to mark it read or delete it</span>
                <Button variant="ghost" size="sm" onClick={handleMarkAllRead} className="text-xs">
                  Mark all as read
                </Button>
                <button type="button" onClick={handleDeleteAll} data-testid="notif-delete-all"
                  aria-label="Delete all notifications" title="Delete all notifications"
                  className="p-2 rounded-md text-red-600 hover:bg-red-50"><Trash2 size={18} /></button>
              </div>
            )}
            {notifications.length === 0 && (
              <Card>
                <CardContent className="py-8 text-center text-gray-500">
                  No notifications yet
                </CardContent>
              </Card>
            )}
            {notifications.map(notif => (
              <SwipeRow key={notif.id} open={swipedId === notif.id}
                onOpenChange={o => setSwipedId(o ? notif.id : null)}
                actions={<>
                  <button type="button" data-testid="notif-mark-read" disabled={notif.is_read}
                    onClick={() => { markOneRead(notif); setSwipedId(null); }}
                    className="flex-1 flex flex-col items-center justify-center gap-0.5 bg-green-600 text-white text-[11px] disabled:bg-gray-300">
                    <Check size={18} /> {notif.is_read ? 'Read' : 'Mark read'}
                  </button>
                  <button type="button" data-testid="notif-delete" onClick={() => deleteOne(notif)}
                    className="flex-1 flex flex-col items-center justify-center gap-0.5 bg-red-600 text-white text-[11px]">
                    <Trash2 size={18} /> Delete
                  </button>
                </>}>
              <Card
                data-testid="notif-card"
                onClick={() => openNotification(notif)}
                className={`${!notif.is_read ? 'border-l-4 border-l-green-500 bg-green-50/50' : ''} ${notif.link || !notif.is_read ? 'cursor-pointer' : ''}`}
              >
                <CardContent className="p-3">
                  <div className="flex items-start gap-2">
                    {notif.sport_type && sportIcon(notif.sport_type)}
                    <div className="flex-1">
                      {notif.game_id && /(Join now!?|Confirm now|Open game|Cancel game\?)$/.test(notif.message) ? (
                        <p className="text-sm text-gray-800">
                          {highlightGameNames(notif.message.replace(/(Join now!?|Confirm now|Open game|Cancel game\?)$/, ''), notif.game_names)}
                          <button
                            type="button"
                            className="font-semibold text-green-700 underline hover:text-green-800"
                            onClick={(e) => {
                              e.stopPropagation(); markOneRead(notif);
                              if (/Cancel game\?$/.test(notif.message) && notif.game_id) { sessionStorage.setItem('open_cancel_game', String(notif.game_id)); onNavigate('game-detail', notif.game_id); }
                              else openFromNotification(notif);
                            }}
                            data-testid="notif-join"
                          >
                            {/Confirm now$/.test(notif.message) ? 'Confirm now' : /Open game$/.test(notif.message) ? 'Open game' : /Cancel game\?$/.test(notif.message) ? 'Cancel game?' : 'Join now!'}
                          </button>
                        </p>
                      ) : (
                        <p className="text-sm text-gray-800">{highlightGameNames(notif.message, notif.game_names)}</p>
                      )}
                      <p className="text-xs text-gray-400 mt-1">
                        {new Date(notif.created_at).toLocaleString()}
                      </p>
                    </div>
                  </div>
                </CardContent>
              </Card>
              </SwipeRow>
            ))}
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
