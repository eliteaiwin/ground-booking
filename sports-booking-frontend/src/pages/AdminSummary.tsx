import { useState, useEffect, useCallback } from 'react';
import { formatPhone } from '@/lib/phone';
import { api } from '../services/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { ArrowLeft, Users, AlertTriangle, Search, CheckCircle, X } from 'lucide-react';
import { formatMoney, sumByCurrency } from '@/lib/currency';
import CurrencyIcon from '@/components/CurrencyIcon';
import { notify } from '@/lib/dialogs';

interface GamePayment {
  game_id: number;
  game_title: string;
  game_date: string;
  sport_type: string;
  ground_name: string;
  game_status: string;
  amount: number;
  paid_amount?: number;
  pending?: number;
  currency?: string;
  status: string;
  paid_at: string | null;
}

interface UserPayment {
  user_id: number;
  name: string;
  phone: string;
  games: GamePayment[];
  total_pending: number;
  total_paid: number;
}

interface GameSummary {
  game_id: number;
  title: string;
  sport_type: string;
  game_date: string;
  ground_name: string;
  cost_per_person: number;
  currency?: string;
  game_status: string;
  total_players: number;
  paid_count: number;
  pending_count: number;
  total_collected: number;
  total_pending: number;
}

interface GameDropdown {
  id: number;
  title: string;
  game_date: string;
  sport_type: string;
  ground_name: string;
  status: string;
}

const sportIcon = (type: string) => {
  void type;
  return <span className="inline-block h-2.5 w-2.5 rounded-full bg-primary-fill" aria-hidden />;
};

interface Props {
  onBack: () => void;
}

const FEE_FIELDS = [
  { key: 'payment_surcharge_percent', label: 'Payment gateway fee (%)' },
  { key: 'payment_gst_percent', label: 'GST on gateway fee (%)' },
  { key: 'payment_dev_share_percent', label: 'App management fee for Elizoph (%)' },
  { key: 'payment_app_fee_gst_percent', label: 'GST on app management fee (%) — set 18 once Elizoph is GST-registered' },
] as const;
type FeeKey = typeof FEE_FIELDS[number]['key'];
type AppFeeSettings = { payments_enabled: boolean } & Record<FeeKey, number>;

export default function AdminSummary({ onBack }: Props) {
  const [perGame, setPerGame] = useState<GameSummary[]>([]);
  const [usersWithPayments, setUsersWithPayments] = useState<UserPayment[]>([]);
  const [gamesDropdown, setGamesDropdown] = useState<GameDropdown[]>([]);
  const [loading, setLoading] = useState(true);
  const [showPaid, setShowPaid] = useState(true);
  const [showUnpaid, setShowUnpaid] = useState(true);
  const [gameStatus, setGameStatus] = useState('all');
  const [dateRange, setDateRange] = useState('today5');
  const [selectedGameId, setSelectedGameId] = useState<number | null>(null);
  const [userSearch, setUserSearch] = useState('');
  const [markPaidPopup, setMarkPaidPopup] = useState<{ userId: number; gameId: number; userName: string; gameTitle: string } | null>(null);
  const [markPaidComment, setMarkPaidComment] = useState('');
  const [markingPaid, setMarkingPaid] = useState(false);
  const [expandedUserId, setExpandedUserId] = useState<number | null>(null);
  const [appSettings, setAppSettings] = useState<AppFeeSettings | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      let paymentStatusFilter: string | undefined;
      if (showPaid && !showUnpaid) paymentStatusFilter = 'paid';
      else if (!showPaid && showUnpaid) paymentStatusFilter = 'pending';
      else paymentStatusFilter = undefined;
      const data = await api.paymentSummary({
        payment_status: paymentStatusFilter,
        game_status: gameStatus === 'all' ? undefined : gameStatus,
        date_range: dateRange === 'all' ? undefined : dateRange,
        game_id: selectedGameId || undefined,
      });
      setPerGame(data.per_game || []);
      setUsersWithPayments(data.users_with_payments || []);
      setGamesDropdown(data.games_dropdown || []);
    } catch { /* ignore */ } finally { setLoading(false); }
  }, [showPaid, showUnpaid, gameStatus, dateRange, selectedGameId]);

  useEffect(() => { fetchData(); }, [fetchData]);

  useEffect(() => {
    api.getAppSettings().then(setAppSettings).catch(() => setAppSettings({
      payments_enabled: false,
      payment_surcharge_percent: 2,
      payment_dev_share_percent: 3,
      payment_gst_percent: 18,
      payment_app_fee_gst_percent: 0,
    }));
  }, []);

  const handleTogglePayments = async (enabled: boolean) => {
    if (!appSettings) return;
    setSettingsLoading(true);
    try {
      const updated = await api.updateAppSettings({ payments_enabled: enabled, payment_surcharge_percent: appSettings.payment_surcharge_percent });
      setAppSettings(updated);
    } catch {
      notify('Failed to update settings');
    } finally {
      setSettingsLoading(false);
    }
  };

  const handleFeeChange = async (key: FeeKey, value: string) => {
    const pct = parseFloat(value);
    if (!appSettings || isNaN(pct)) return;
    setSettingsLoading(true);
    try {
      const updated = await api.updateAppSettings({ [key]: pct });
      setAppSettings(updated);
    } catch {
      notify('Failed to update settings');
    } finally {
      setSettingsLoading(false);
    }
  };

  const byCurrency = (totals: [string, number][]) =>
    (totals.length ? totals : [['₹', 0] as [string, number]]).map(([c, n]) => formatMoney(n.toFixed(2), c)).join(' · ');
  const totalCollected = byCurrency(sumByCurrency(perGame, g => g.currency, g => g.total_collected));
  const totalPendingAmount = byCurrency(sumByCurrency(perGame, g => g.currency, g => g.total_pending));

  const filteredUsers = usersWithPayments.filter(u => {
    if (!userSearch) return true;
    const q = userSearch.toLowerCase();
    return u.name.toLowerCase().includes(q) || u.phone.includes(q);
  });

  const handleMarkPaid = async () => {
    if (!markPaidPopup) return;
    setMarkingPaid(true);
    try {
      await api.markPaidWithComment(markPaidPopup.gameId, markPaidPopup.userId, markPaidComment);
      setMarkPaidPopup(null);
      setMarkPaidComment('');
      fetchData();
    } catch { notify('Failed to mark as paid'); } finally { setMarkingPaid(false); }
  };

  const gameStatusLabel = (s: string) => {
    if (s === 'voting_open') return 'Open for Nomination';
    if (s === 'in_progress') return 'Game Started';
    if (s === 'completed') return 'Completed';
    if (s === 'draft') return 'Draft';
    if (s === 'abandoned') return 'Abandoned';
    return s;
  };

  return (
    <div className="min-h-screen bg-bg">
      <header className="bg-hero text-on-hero">
        <div className="max-w-lg mx-auto px-4 py-3">
          <button onClick={onBack} className="flex items-center gap-1 text-sm mb-2 hover:underline">
            <ArrowLeft size={16} /> Back
          </button>
          <h1 className="text-xl font-bold">Payment Summary</h1>
        </div>
      </header>

      <div className="max-w-lg mx-auto px-4 py-4 space-y-4">
        {/* Filters */}
        <Card>
          <CardContent className="p-4 space-y-3">
            <p className="text-sm font-semibold text-text">Filters</p>
            <div className="flex items-center gap-4">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={showPaid} onChange={e => setShowPaid(e.target.checked)} className="rounded border-border" /> Paid
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={showUnpaid} onChange={e => setShowUnpaid(e.target.checked)} className="rounded border-border" /> Unpaid
              </label>
            </div>
            <div>
              <label className="text-xs text-muted block mb-1">Game Status</label>
              <select value={gameStatus} onChange={e => { setGameStatus(e.target.value); setSelectedGameId(null); }} className="w-full border rounded-md p-2 text-sm">
                <option value="all">All</option>
                <option value="voting_open">Open for Nomination</option>
                <option value="completed">Closed</option>
                <option value="abandoned">Abandon</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-muted block mb-1">Date Range</label>
              <select value={dateRange} onChange={e => { setDateRange(e.target.value); setSelectedGameId(null); }} className="w-full border rounded-md p-2 text-sm">
                <option value="today5">Today +/- 5 days</option>
                <option value="month">Last One Month</option>
                <option value="year">Last One Year</option>
                <option value="all">All</option>
              </select>
            </div>
            <div>
              <label className="text-xs text-muted block mb-1">Select Game</label>
              <select value={selectedGameId || ''} onChange={e => setSelectedGameId(e.target.value ? Number(e.target.value) : null)} className="w-full border rounded-md p-2 text-sm">
                <option value="">All Games</option>
                {gamesDropdown.map(g => (<option key={g.id} value={g.id}>{g.game_date} {g.title}</option>))}
              </select>
            </div>
          </CardContent>
        </Card>

        {/* App Settings */}
        {appSettings && (
          <Card>
            <CardContent className="p-4 space-y-3">
              <p className="text-sm font-semibold text-text">App Settings</p>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={appSettings.payments_enabled}
                  onChange={e => handleTogglePayments(e.target.checked)}
                  disabled={settingsLoading}
                  className="rounded border-border"
                />
                In-App Payments Enabled
              </label>
              {FEE_FIELDS.map(f => (
                <div key={f.key}>
                  <label className="text-xs text-muted block mb-1">{f.label}</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    value={appSettings[f.key]}
                    onChange={e => handleFeeChange(f.key, e.target.value)}
                    disabled={settingsLoading}
                    className="w-full border rounded-md p-2 text-sm"
                  />
                </div>
              ))}
              <p className="text-xs text-muted">
                When disabled, players cannot pay through the app and moderators mark payments offline. For games set to "Pay through the app", each player pays their ground fee share plus the app management fee (and its GST, if set) plus the gateway fee and its GST. The payment receiver gets the full ground fee; Elizoph keeps the app management fee.
              </p>
            </CardContent>
          </Card>
        )}

        {loading ? (
          <p className="text-center text-muted py-8">Loading...</p>
        ) : (
          <>
            {/* Overall Summary */}
            <div className="grid grid-cols-2 gap-3">
              <Card className="border-primary/30 bg-success-soft">
                <CardContent className="p-4 text-center">
                  <CurrencyIcon currency={perGame[0]?.currency} size={20} className="mx-auto text-primary mb-1" />
                  <p className="text-2xl font-bold text-primary">{totalCollected}</p>
                  <p className="text-xs text-primary">Total Collected</p>
                </CardContent>
              </Card>
              <Card className="border-danger/40 bg-danger-soft">
                <CardContent className="p-4 text-center">
                  <AlertTriangle size={20} className="mx-auto text-danger mb-1" />
                  <p className={`text-2xl font-bold ${/[1-9]/.test(String(totalPendingAmount)) ? 'text-danger' : 'text-muted'}`}>{totalPendingAmount}</p>
                  <p className={`text-xs ${/[1-9]/.test(String(totalPendingAmount)) ? 'text-danger' : 'text-muted'}`}>Total Pending</p>
                </CardContent>
              </Card>
            </div>

            {/* Per-Game Breakdown */}
            <Card>
              <CardHeader><CardTitle className="text-base">Per-Game Breakdown</CardTitle></CardHeader>
              <CardContent className="p-4 pt-0 space-y-3">
                {perGame.length === 0 ? (
                  <p className="text-sm text-muted">No games match the current filters</p>
                ) : (
                  perGame.map(g => (
                    <div key={g.game_id} className="border-b pb-3 last:border-b-0">
                      <div className="flex items-center gap-2 mb-1">
                        {sportIcon(g.sport_type)}
                        <span className="font-medium text-sm">{g.title}</span>
                        <Badge className="text-xs" variant="outline">{gameStatusLabel(g.game_status)}</Badge>
                      </div>
                      <p className="text-xs text-muted mb-2">{g.ground_name} - {g.game_date}</p>
                      <div className="flex items-center gap-3 text-xs">
                        <span className="text-primary">{g.paid_count} paid</span>
                        <span className="text-danger">{g.pending_count} pending</span>
                        <span className="text-muted">
                          {formatMoney(g.total_collected.toFixed(2), g.currency)} / {formatMoney((g.total_collected + g.total_pending).toFixed(2), g.currency)}
                        </span>
                      </div>
                      {g.total_players > 0 && (
                        <div className="mt-1 w-full bg-surface-2 rounded-full h-2">
                          <div className="bg-primary rounded-full h-2 transition-all" style={{ width: `${(g.paid_count / g.total_players) * 100}%` }} />
                        </div>
                      )}
                    </div>
                  ))
                )}
              </CardContent>
            </Card>

            {/* Users Section */}
            <Card className="border-primary/30">
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2"><Users size={16} /> Users</CardTitle>
              </CardHeader>
              <CardContent className="p-4 pt-0 space-y-3">
                <div className="relative">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
                  <input type="text" placeholder="Search user by name or phone..." value={userSearch} onChange={e => setUserSearch(e.target.value)} className="w-full pl-9 pr-3 py-2 border rounded-md text-sm" />
                </div>
                {filteredUsers.length === 0 ? (
                  <p className="text-sm text-muted text-center py-2">No users match</p>
                ) : (
                  filteredUsers.map(u => (
                    <div key={u.user_id} className="border rounded-lg overflow-hidden">
                      <button onClick={() => setExpandedUserId(expandedUserId === u.user_id ? null : u.user_id)} className="w-full flex items-center justify-between p-3 text-left hover:bg-bg">
                        <div>
                          <p className="font-medium text-sm">{u.name}</p>
                          <p className="text-xs text-muted">{formatPhone(u.phone)} - {u.games.length} game(s)</p>
                        </div>
                        <div className="flex items-center gap-2">
                          {u.total_pending > 0 && <Badge className="bg-danger-soft text-danger">{byCurrency(sumByCurrency(u.games.filter(g => g.status !== 'paid'), g => g.currency, g => g.pending ?? g.amount).filter(([, n]) => n > 0))}</Badge>}
                          {u.total_paid > 0 && <Badge className="bg-success-soft text-primary">{byCurrency(sumByCurrency(u.games.filter(g => g.status === 'paid'), g => g.currency, g => g.paid_amount ?? g.amount).filter(([, n]) => n > 0))}</Badge>}
                        </div>
                      </button>
                      {expandedUserId === u.user_id && (
                        <div className="border-t bg-bg p-3 space-y-2">
                          {u.games.map((g, idx) => (
                            <div key={idx} className="flex items-center justify-between text-xs border-b pb-2 last:border-b-0">
                              <div className="flex-1">
                                <div className="flex items-center gap-1">{sportIcon(g.sport_type)}<span className="font-medium">{g.game_title}</span></div>
                                <p className="text-muted">{g.ground_name} - {g.game_date}</p>
                                <Badge variant="outline" className="text-xs mt-1">{gameStatusLabel(g.game_status)}</Badge>
                              </div>
                              <div className="text-right flex items-center gap-2">
                                <div>
                                  <p className="font-bold">{formatMoney(g.amount.toFixed(2), g.currency)}</p>
                                  <Badge className={g.status === 'paid' ? 'bg-success-soft text-primary' : 'bg-danger-soft text-danger'}>{g.status === 'paid' ? 'Paid' : 'Unpaid'}</Badge>
                                </div>
                                {g.status === 'pending' && (
                                  <button onClick={(e) => { e.stopPropagation(); setMarkPaidPopup({ userId: u.user_id, gameId: g.game_id, userName: u.name, gameTitle: g.game_title }); }} className="bg-primary text-on-primary text-xs px-2 py-1 rounded hover:bg-primary/90 whitespace-nowrap">Mark as Paid</button>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </>
        )}
      </div>

      {/* Mark as Paid Popup */}
      {markPaidPopup && (
        <div className="fixed inset-0 bg-scrim/50 flex items-center justify-center z-50 p-4">
          <div className="bg-surface rounded-xl w-full max-w-sm p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-lg flex items-center gap-2"><CheckCircle size={20} className="text-primary" /> Mark as Paid</h3>
              <button onClick={() => { setMarkPaidPopup(null); setMarkPaidComment(''); }}><X size={20} className="text-muted" /></button>
            </div>
            <div className="text-sm text-muted">
              <p><strong>User:</strong> {markPaidPopup.userName}</p>
              <p><strong>Game:</strong> {markPaidPopup.gameTitle}</p>
            </div>
            <div>
              <label className="text-sm font-medium text-text block mb-1">Comment</label>
              <textarea value={markPaidComment} onChange={e => setMarkPaidComment(e.target.value)} placeholder="e.g. Paid to Sri on 22-Mar-26 on Gpay" className="w-full border rounded-md p-2 text-sm h-20 resize-none" />
            </div>
            <div className="flex gap-3">
              <button onClick={() => { setMarkPaidPopup(null); setMarkPaidComment(''); }} className="flex-1 border rounded-lg py-2 text-sm hover:bg-bg">Cancel</button>
              <button onClick={handleMarkPaid} disabled={markingPaid} className="flex-1 bg-primary text-on-primary rounded-lg py-2 text-sm hover:bg-primary/90 disabled:opacity-50">{markingPaid ? 'Saving...' : 'Confirm Payment'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
