import { useState, useEffect } from 'react';
import { api } from '../services/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ArrowLeft, Settings, Trophy, Eye, SlidersHorizontal, X } from 'lucide-react';
import { formatPhone } from '@/lib/phone';
import { useAuth } from '../context/AuthContext';
import { ALL_SPORTS, useSports } from '../lib/sports';
import CurrencyIcon from '@/components/CurrencyIcon';
import PaymentCollectionChoice from '@/components/PaymentCollectionChoice';
import { Switch } from '@/components/ui/switch';

interface Props {
  onBack: () => void;
}

interface GameDefaults {
  default_payee: { id: number; name: string; phone: string } | null;
  default_quit_penalty_hours: number;
  default_potd_delay_minutes: number;
  allow_position_selection: boolean;
  show_quit_penalty: boolean;
  pay_first_enabled: boolean;
  default_payment_collection?: string;
  roster_edit_days?: number;
  late_quit_hours?: number;
  show_decimal_amounts?: boolean;
  payment_reminder_gap_hours?: number;
  max_guests_per_player?: number;
}

type UserLite = { id: number; name: string; phone: string };

function PayFirstPlayers() {
  const [players, setPlayers] = useState<UserLite[]>([]);
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<UserLite[]>([]);
  const [error, setError] = useState('');

  const load = () => api.getPayFirstPlayers().then(setPlayers).catch(() => setPlayers([]));
  useEffect(() => { load(); }, []);

  useEffect(() => {
    if (search.trim().length < 2) { setResults([]); return; }
    const t = setTimeout(() => {
      api.playerSearch(search.trim())
        .then((u: UserLite[]) => setResults(u.slice(0, 8)))
        .catch(() => setResults([]));
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const setPayFirst = async (id: number, on: boolean) => {
    setError('');
    try {
      await api.setPayFirst(id, on);
      setSearch(''); setResults([]);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update');
    }
  };

  return (
    <div className="space-y-2 pl-6" data-testid="pay-first-players">
      <p className="text-xs text-gray-500">These players are added to a game only after paying, whether self-joined or nominated.</p>
      {players.length === 0 && <p className="text-xs text-gray-400">No players set to Pay first.</p>}
      {players.map(p => (
        <div key={p.id} className="flex items-center justify-between text-sm border rounded-md px-3 py-1.5">
          <span>{p.name} <span className="text-xs text-gray-400">{formatPhone(p.phone)}</span></span>
          <button type="button" aria-label={`Remove ${p.name}`} className="text-red-500 hover:text-red-700" onClick={() => setPayFirst(p.id, false)}><X size={16} /></button>
        </div>
      ))}
      <Input placeholder="Type a name or phone to add a player" value={search} onChange={e => setSearch(e.target.value)} data-testid="pay-first-search" />
      {results.length > 0 && (
        <div className="border rounded-md divide-y max-h-48 overflow-y-auto">
          {results.filter(u => !players.some(p => p.id === u.id)).map(u => (
            <button key={u.id} type="button" className="w-full text-left px-3 py-2 text-sm hover:bg-green-50 flex justify-between" onClick={() => setPayFirst(u.id, true)}>
              <span>{u.name}</span><span className="text-xs text-gray-400">{formatPhone(u.phone)}</span>
            </button>
          ))}
        </div>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

function GuestLimits({ max }: { max: number }) {
  const [players, setPlayers] = useState<(UserLite & { max_guests: number })[]>([]);
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<UserLite[]>([]);
  const [error, setError] = useState('');

  const load = () => api.getGuestLimits().then(setPlayers).catch(() => setPlayers([]));
  useEffect(() => { load(); }, []);

  useEffect(() => {
    if (search.trim().length < 2) { setResults([]); return; }
    const t = setTimeout(() => {
      api.playerSearch(search.trim())
        .then((u: UserLite[]) => setResults(u.slice(0, 8)))
        .catch(() => setResults([]));
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const setLimit = async (id: number, value: number | null) => {
    setError('');
    try {
      await api.setGuestLimit(id, value);
      setSearch(''); setResults([]);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update');
    }
  };

  const options = Array.from({ length: max + 1 }, (_, i) => i);
  return (
    <div className="space-y-2 pl-6" data-testid="guest-limits">
      <p className="text-xs text-gray-500">Players below can bring fewer guests than the default, or none.</p>
      {players.map(p => (
        <div key={p.id} className="flex items-center justify-between gap-2 text-sm border rounded-md px-3 py-1.5">
          <span className="truncate">{p.name} <span className="text-xs text-gray-400">{formatPhone(p.phone)}</span></span>
          <div className="flex items-center gap-2 shrink-0">
            <select className="border rounded px-1 py-0.5 text-xs" value={Math.min(p.max_guests, max)} aria-label={`Guests for ${p.name}`}
              data-testid={`guest-limit-${p.id}`} onChange={e => setLimit(p.id, parseInt(e.target.value))}>
              {options.map(n => <option key={n} value={n}>{n === 0 ? 'No guests' : `Up to ${n}`}</option>)}
            </select>
            <button type="button" aria-label={`Reset ${p.name}`} className="text-red-500 hover:text-red-700" onClick={() => setLimit(p.id, null)}><X size={16} /></button>
          </div>
        </div>
      ))}
      <Input placeholder="Type a name or phone to limit a player" value={search} onChange={e => setSearch(e.target.value)} data-testid="guest-limit-search" />
      {results.length > 0 && (
        <div className="border rounded-md divide-y max-h-48 overflow-y-auto">
          {results.filter(u => !players.some(p => p.id === u.id)).map(u => (
            <button key={u.id} type="button" className="w-full text-left px-3 py-2 text-sm hover:bg-green-50 flex justify-between" onClick={() => setLimit(u.id, 0)}>
              <span>{u.name}</span><span className="text-xs text-gray-400">{formatPhone(u.phone)}</span>
            </button>
          ))}
        </div>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

type GuestRow = { id: number; name: string; host_name: string; games: number; last_game: string };

function GuestLinkCard() {
  const [guests, setGuests] = useState<GuestRow[]>([]);
  const [linking, setLinking] = useState<GuestRow | null>(null);
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<UserLite[]>([]);
  const [picked, setPicked] = useState<UserLite | null>(null);
  const [message, setMessage] = useState('');

  const load = () => api.listGuests().then(setGuests).catch(() => setGuests([]));
  useEffect(() => { load(); }, []);

  useEffect(() => {
    if (search.trim().length < 2) { setResults([]); return; }
    const t = setTimeout(() => {
      api.playerSearch(search.trim())
        .then((u: UserLite[]) => setResults(u.slice(0, 8)))
        .catch(() => setResults([]));
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const close = () => { setLinking(null); setPicked(null); setSearch(''); setResults([]); };
  const link = async () => {
    if (!linking || !picked) return;
    try {
      const r = await api.linkGuest(linking.id, picked.id);
      setMessage(r.message); close(); load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : 'Could not link');
    }
  };

  return (
    <Card data-testid="guest-link-card">
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Link guests to players</CardTitle>
        <p className="text-xs text-gray-500">When a guest joins the app, link them here. Their games, goals, Player of the Day votes and payments move to their account, and old games show their name.</p>
      </CardHeader>
      <CardContent className="space-y-2">
        {guests.length === 0 && <p className="text-xs text-gray-400">No guests to link.</p>}
        {guests.map(g => (
          <div key={g.id} className="border rounded-md px-3 py-1.5 text-sm space-y-2" data-testid={`guest-row-${g.id}`}>
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0">
                <span className="font-medium">{g.name}</span>
                <span className="block text-xs text-gray-500">Guest of {g.host_name || 'unknown'} · {g.games} game{g.games === 1 ? '' : 's'}{g.last_game ? `, last ${g.last_game}` : ''}</span>
              </span>
              {linking?.id !== g.id && (
                <Button size="sm" variant="outline" className="h-7 text-xs shrink-0" data-testid={`link-guest-${g.id}`}
                  onClick={() => { close(); setLinking(g); setMessage(''); }}>Link to player</Button>
              )}
            </div>
            {linking?.id === g.id && (
              <div className="space-y-2">
                {picked ? (
                  <div className="flex items-center justify-between gap-2 bg-green-50 rounded px-2 py-1">
                    <span>{g.name} → <b>{picked.name}</b></span>
                    <div className="flex gap-1">
                      <Button size="sm" className="h-7 text-xs bg-green-600 hover:bg-green-700" data-testid="confirm-link" onClick={link}>Link</Button>
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setPicked(null)}>Change</Button>
                    </div>
                  </div>
                ) : (
                  <Input autoFocus placeholder="Type the player's name or phone" value={search} onChange={e => setSearch(e.target.value)} data-testid="link-guest-search" />
                )}
                {!picked && results.length > 0 && (
                  <div className="border rounded-md divide-y max-h-48 overflow-y-auto">
                    {results.map(u => (
                      <button key={u.id} type="button" className="w-full text-left px-3 py-2 text-sm hover:bg-green-50 flex justify-between" onClick={() => setPicked(u)}>
                        <span>{u.name}</span><span className="text-xs text-gray-400">{formatPhone(u.phone)}</span>
                      </button>
                    ))}
                  </div>
                )}
                <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={close}>Cancel</Button>
              </div>
            )}
          </div>
        ))}
        {message && <p className="text-xs text-gray-600" data-testid="guest-link-message">{message}</p>}
      </CardContent>
    </Card>
  );
}

function SportVisibilityCard() {
  const { appSettings, refreshAppSettings } = useAuth();
  const [openSport, setOpenSport] = useState('');
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<UserLite[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const publicSports = appSettings?.public_sports ?? appSettings?.enabled_sports ?? ['soccer'];
  const early = appSettings?.sport_early_access ?? {};

  useEffect(() => {
    if (search.trim().length < 2) { setResults([]); return; }
    const t = setTimeout(() => {
      api.playerSearch(search.trim()).then((u: UserLite[]) => setResults(u.slice(0, 8))).catch(() => setResults([]));
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const save = async (body: { enabled_sports?: string[]; sport_early_access?: Record<string, number[]> }) => {
    setSaving(true); setError('');
    try {
      await api.updateAppSettings(body);
      await refreshAppSettings();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };
  const earlyIds = (): Record<string, number[]> =>
    Object.fromEntries(Object.entries(early).map(([k, v]) => [k, v.map(u => u.id)]));
  const togglePublic = (key: string) => {
    const next = publicSports.includes(key) ? publicSports.filter(s => s !== key) : [...publicSports, key];
    if (next.length === 0) { setError('At least one sport must be public'); return; }
    save({ enabled_sports: next });
  };
  const setEarly = (key: string, ids: number[]) => {
    save({ sport_early_access: { ...earlyIds(), [key]: ids } });
    setSearch(''); setResults([]);
  };

  return (
    <Card data-testid="sport-visibility">
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2"><Trophy size={18} /> Sports</CardTitle>
        <p className="text-sm text-gray-500">Public sports are visible to everyone. Give early access to chosen players to try a sport before making it public.</p>
      </CardHeader>
      <CardContent className="space-y-2">
        {error && <p className="text-xs text-red-600">{error}</p>}
        {ALL_SPORTS.map(sport => {
          const isPublic = publicSports.includes(sport.key);
          const users = early[sport.key] ?? [];
          return (
            <div key={sport.key} className="border rounded-lg p-2.5" data-testid={`sport-row-${sport.key}`}>
              <div className="flex items-center gap-2">
                <span className="text-xl">{sport.icon}</span>
                <span className="text-sm font-medium flex-1">{sport.label}</span>
                {!isPublic && (
                  <button type="button" className="text-xs text-blue-600" onClick={() => setOpenSport(openSport === sport.key ? '' : sport.key)}>
                    Early access ({users.length})
                  </button>
                )}
                <span className="text-xs text-gray-500">Public</span>
                <Switch checked={isPublic} disabled={saving} onCheckedChange={() => togglePublic(sport.key)} aria-label={`${sport.label} public`} />
              </div>
              {!isPublic && openSport === sport.key && (
                <div className="mt-2 space-y-1.5 pl-8">
                  {users.length === 0 && <p className="text-xs text-gray-400">Nobody has early access yet.</p>}
                  {users.map(u => (
                    <div key={u.id} className="flex items-center justify-between text-sm border rounded-md px-2 py-1">
                      <span>{u.name} <span className="text-xs text-gray-400">{u.phone}</span></span>
                      <button type="button" aria-label={`Remove ${u.name}`} className="text-red-500" onClick={() => setEarly(sport.key, users.filter(x => x.id !== u.id).map(x => x.id))}><X size={14} /></button>
                    </div>
                  ))}
                  <Input className="h-8 text-sm" placeholder="Search player to give early access" value={search} onChange={e => setSearch(e.target.value)} />
                  {results.filter(r => !users.some(u => u.id === r.id)).map(r => (
                    <button key={r.id} type="button" className="w-full text-left text-sm px-2 py-1 rounded hover:bg-green-50" onClick={() => setEarly(sport.key, [...users.map(x => x.id), r.id])}>
                      {r.name} <span className="text-xs text-gray-400">{r.phone}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

function GameDefaultsCard() {
  const [defaults, setDefaults] = useState<GameDefaults | null>(null);
  const [potd, setPotd] = useState('1440');
  const [quit, setQuit] = useState('0');
  const [rosterDays, setRosterDays] = useState('3');
  const [lateQuit, setLateQuit] = useState('2');
  const [reminderGap, setReminderGap] = useState('24');
  const [maxGuests, setMaxGuests] = useState('3');
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<{ id: number; name: string; phone: string }[]>([]);
  const [message, setMessage] = useState('');

  useEffect(() => {
    api.getGameDefaults().then((d: GameDefaults) => {
      setDefaults(d);
      setPotd(String(d.default_potd_delay_minutes));
      setQuit(String(d.default_quit_penalty_hours));
      setRosterDays(String(d.roster_edit_days ?? 3));
      setLateQuit(String(d.late_quit_hours ?? 2));
      setReminderGap(String(d.payment_reminder_gap_hours ?? 24));
      setMaxGuests(String(d.max_guests_per_player ?? 3));
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (search.trim().length < 2) { setResults([]); return; }
    const t = setTimeout(() => {
      api.playerSearch(search.trim())
        .then((u: { id: number; name: string; phone: string }[]) => setResults(u.slice(0, 8)))
        .catch(() => setResults([]));
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  const save = async (data: Parameters<typeof api.updateGameDefaults>[0]) => {
    try {
      setDefaults(await api.updateGameDefaults(data));
      setMessage('Saved');
      setTimeout(() => setMessage(''), 2000);
    } catch (err: unknown) {
      setMessage(err instanceof Error ? err.message : 'Save failed');
    }
  };

  if (!defaults) return null;
  return (
    <Card data-testid="game-defaults">
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2"><SlidersHorizontal size={18} /> Game Defaults</CardTitle>
        <p className="text-sm text-gray-500">Used for every new game.</p>
      </CardHeader>
      <CardContent className="space-y-4">
        {message && <div className={`p-2 rounded-md text-sm ${message === 'Saved' ? 'bg-green-50 text-green-600' : 'bg-red-50 text-red-600'}`}>{message}</div>}
        <div className="space-y-2">
          <Label>Payment Receiver</Label>
          <p className="text-sm">
            {defaults.default_payee
              ? <><strong>{defaults.default_payee.name}</strong> <span className="text-gray-500">({formatPhone(defaults.default_payee.phone)})</span></>
              : <span className="text-gray-500">Not set</span>}
          </p>
          <Input placeholder="Type a name or phone to change" value={search} onChange={e => setSearch(e.target.value)} />
          {results.length > 0 && (
            <div className="border rounded-md divide-y max-h-48 overflow-y-auto">
              {results.map(u => (
                <button key={u.id} type="button" className="w-full text-left px-3 py-2 text-sm hover:bg-green-50 flex justify-between"
                  onClick={() => { save({ default_payee_user_id: u.id }); setSearch(''); setResults([]); }}>
                  <span>{u.name}</span><span className="text-xs text-gray-400">{formatPhone(u.phone)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label>Quit penalty (hours before game)</Label>
            <Input type="number" min="0" max="72" value={quit} onChange={e => setQuit(e.target.value)}
              onBlur={() => save({ default_quit_penalty_hours: parseInt(quit) || 0 })} />
          </div>
          <div className="space-y-2">
            <Label>Player of the Day nominations open for (minutes)</Label>
            <Input type="number" min="1" max="10080" value={potd} onChange={e => setPotd(e.target.value)}
              onBlur={() => save({ default_potd_delay_minutes: parseInt(potd) || 1440 })} />
          </div>
        </div>
        <p className="text-xs text-gray-500 -mt-2">Default 1440 minutes (24 hours) after the game ends, then the winner is announced.</p>
        <div className="space-y-2 max-w-[50%]">
          <Label>Add/remove players after the game (days)</Label>
          <Input type="number" min="1" max="365" value={rosterDays} onChange={e => setRosterDays(e.target.value)}
            data-testid="roster-edit-days" onBlur={() => save({ roster_edit_days: parseInt(rosterDays) || 3 })} />
          <p className="text-xs text-gray-500">After this, players of a completed game are locked.</p>
        </div>
        <div className="space-y-2 max-w-[50%]">
          <Label>Players can't quit themselves within (hours before game)</Label>
          <Input type="number" min="0" max="72" value={lateQuit} onChange={e => setLateQuit(e.target.value)}
            data-testid="late-quit-hours" onBlur={() => save({ late_quit_hours: parseInt(lateQuit) || 0 })} />
          <p className="text-xs text-gray-500">They're asked to contact a moderator instead. 0 turns this off.</p>
        </div>
        <div className="space-y-2 max-w-[50%]">
          <Label>Max guests per player (+1, +2, ...)</Label>
          <Input type="number" min="0" max="10" value={maxGuests} onChange={e => setMaxGuests(e.target.value)}
            data-testid="max-guests" onBlur={() => save({ max_guests_per_player: Math.max(0, Math.min(10, parseInt(maxGuests) || 0)) })} />
          <p className="text-xs text-gray-500">The player pays for their guests. 0 turns guests off.</p>
        </div>
        {(defaults?.max_guests_per_player ?? 0) > 0 && <GuestLimits max={defaults?.max_guests_per_player ?? 3} />}
        <div className="space-y-2 max-w-[50%]">
          <Label>Gap between payment reminders (hours)</Label>
          <Input type="number" min="1" max="168" value={reminderGap} onChange={e => setReminderGap(e.target.value)}
            data-testid="reminder-gap-hours" onBlur={() => save({ payment_reminder_gap_hours: parseInt(reminderGap) || 24 })} />
          <p className="text-xs text-gray-500">A player isn't reminded again until this long after the "Game completed, please pay" message or their last reminder.</p>
        </div>
        <label className="flex items-center justify-between gap-3 text-sm">
          <span>Let players choose a position when joining a game</span>
          <Switch checked={defaults.allow_position_selection} onCheckedChange={v => save({ allow_position_selection: v })} data-testid="allow-positions" />
        </label>
        <label className="flex items-center justify-between gap-3 text-sm">
          <span>Show quit penalty (on Create Game and game pages)</span>
          <Switch checked={defaults.show_quit_penalty} onCheckedChange={v => save({ show_quit_penalty: v })} data-testid="show-quit-penalty" />
        </label>
        <label className="flex items-center justify-between gap-3 text-sm">
          <span>Show amounts with decimals in notifications (e.g. 1200.50 instead of 1201)</span>
          <Switch checked={!!defaults.show_decimal_amounts} onCheckedChange={v => save({ show_decimal_amounts: v })} data-testid="show-decimal-amounts" />
        </label>
        <label className="flex items-center justify-between gap-3 text-sm">
          <span>Use Pay first (chosen players must pay before they are added to a game)</span>
          <Switch checked={defaults.pay_first_enabled} onCheckedChange={v => save({ pay_first_enabled: v })} data-testid="pay-first-enabled" />
        </label>
        {defaults.pay_first_enabled && <PayFirstPlayers />}
        <div className="space-y-1" data-testid="default-payment-collection">
          <Label className="text-sm">How players pay (default for new games)</Label>
          <PaymentCollectionChoice value={defaults.default_payment_collection || 'offline'}
            onChange={v => save({ default_payment_collection: v })} />
        </div>
      </CardContent>
    </Card>
  );
}

export default function ModeratorPreferences({ onBack }: Props) {
  const { user, appSettings, refreshAppSettings, isAdmin } = useAuth();
  const visibleSports = useSports();
  const [prefs, setPrefs] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    loadPrefs();
  }, []);

  const loadPrefs = async () => {
    try {
      const data = await api.getPreferences();
      const map: Record<string, number> = {};
      data.forEach((p: { sport_type: string; default_max_players: number }) => {
        map[p.sport_type] = p.default_max_players;
      });
      // Fill defaults for any missing sports
      ALL_SPORTS.forEach(s => {
        if (!map[s.key]) map[s.key] = s.defaultPlayers;
      });
      setPrefs(map);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async (sportKey: string) => {
    setSaving(sportKey);
    try {
      await api.updatePreference(sportKey, prefs[sportKey] || 10);
      setSuccess(sportKey);
      setTimeout(() => setSuccess(''), 2000);
    } catch (err) {
      console.error(err);
    } finally {
      setSaving('');
    }
  };

  const handleSaveAll = async () => {
    setSaving('all');
    try {
      for (const sport of ALL_SPORTS) {
        await api.updatePreference(sport.key, prefs[sport.key] || sport.defaultPlayers);
      }
      setSuccess('all');
      setTimeout(() => setSuccess(''), 2000);
    } catch (err) {
      console.error(err);
    } finally {
      setSaving('');
    }
  };

  const handleTogglePayments = async () => {
    if (!isAdmin || !appSettings) return;
    setSaving('payments');
    try {
      await api.updateAppSettings({ payments_enabled: !appSettings.payments_enabled, payment_surcharge_percent: appSettings.payment_surcharge_percent });
      await refreshAppSettings();
      setSuccess('payments');
      setTimeout(() => setSuccess(''), 2000);
    } catch (err) {
      console.error(err);
    } finally {
      setSaving('');
    }
  };

  const handleSurchargeChange = async (value: string) => {
    if (!isAdmin || !appSettings) return;
    const pct = parseFloat(value);
    if (isNaN(pct)) return;
    setSaving('payments');
    try {
      await api.updateAppSettings({ payments_enabled: appSettings.payments_enabled, payment_surcharge_percent: pct });
      await refreshAppSettings();
      setSuccess('payments');
      setTimeout(() => setSuccess(''), 2000);
    } catch (err) {
      console.error(err);
    } finally {
      setSaving('');
    }
  };

  const handleDisplayChange = async (value: string) => {
    if (!isAdmin || !appSettings) return;
    setSaving('display');
    try {
      await api.updateAppSettings({ player_name_display: value });
      localStorage.setItem('player_name_display', value);
      await refreshAppSettings();
      setSuccess('display');
      setTimeout(() => setSuccess(''), 2000);
    } catch (err) {
      console.error(err);
    } finally {
      setSaving('');
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="text-gray-500">Loading...</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-green-600 text-white">
        <div className="max-w-lg mx-auto px-4 py-3">
          <button onClick={onBack} className="flex items-center gap-1 text-sm mb-2 hover:underline">
            <ArrowLeft size={16} /> Back
          </button>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <Settings size={20} /> Admin & Moderator Preferences
          </h1>
        </div>
      </header>
      <div className="max-w-lg mx-auto px-4 py-4 space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Default Player Count per Sport</CardTitle>
            <p className="text-sm text-gray-500">Set the default number of players for each sport. This will auto-fill when creating new games.</p>
          </CardHeader>
          <CardContent className="space-y-4">
            {success === 'all' && <div className="bg-green-50 text-green-600 p-3 rounded-md text-sm">All preferences saved!</div>}
            {visibleSports.map(sport => (
              <div key={sport.key} className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg">
                <span className="text-2xl">{sport.icon}</span>
                <div className="flex-1">
                  <Label className="text-sm font-medium">{sport.label}</Label>
                  <Input
                    type="number"
                    min="2"
                    max="100"
                    value={prefs[sport.key] || sport.defaultPlayers}
                    onChange={(e) => setPrefs(prev => ({ ...prev, [sport.key]: parseInt(e.target.value) || 0 }))}
                    className="mt-1"
                  />
                </div>
                <Button
                  size="sm"
                  onClick={() => handleSave(sport.key)}
                  disabled={saving === sport.key}
                  className="bg-green-600 hover:bg-green-700"
                >
                  {saving === sport.key ? '...' : success === sport.key ? 'Saved!' : 'Save'}
                </Button>
              </div>
            ))}
            <Button onClick={handleSaveAll} className="w-full bg-green-600 hover:bg-green-700" disabled={saving === 'all'}>
              {saving === 'all' ? 'Saving All...' : 'Save All Preferences'}
            </Button>
          </CardContent>
        </Card>

        <GameDefaultsCard />
        <GuestLinkCard />

        {isAdmin && appSettings && <SportVisibilityCard />}

        {isAdmin && appSettings && (
          <Card>
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2"><CurrencyIcon currency={user?.currency} size={18} /> Payments</CardTitle>
              <p className="text-sm text-gray-500">Toggle in-app payments and surcharge.</p>
            </CardHeader>
            <CardContent className="space-y-4">
              {success === 'payments' && <div className="bg-green-50 text-green-600 p-3 rounded-md text-sm">Payment settings saved!</div>}
              <label className="flex items-center justify-between gap-3 text-sm">
                <span>In-App Payments Enabled</span>
                <Switch checked={appSettings.payments_enabled} onCheckedChange={() => handleTogglePayments()}
                  disabled={saving === 'payments'} />
              </label>
              <div>
                <label className="text-xs text-gray-500 block mb-1">Payment Surcharge (%)</label>
                <Input
                  type="number"
                  step="0.1"
                  min="0"
                  value={appSettings.payment_surcharge_percent}
                  onChange={(e) => handleSurchargeChange(e.target.value)}
                  disabled={saving === 'payments'}
                  className="w-full"
                />
              </div>
              <p className="text-xs text-gray-500">
                When disabled, players cannot pay through the app and moderators mark payments offline. When enabled, costs include the surcharge.
              </p>
            </CardContent>
          </Card>
        )}

        {isAdmin && appSettings && (
          <Card>
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2"><Eye size={18} /> Player Name Display</CardTitle>
              <p className="text-sm text-gray-500">Choose how player names appear in rosters and lists. "visible" options show full mobile numbers to everyone; otherwise only admins, moderators and ground managers see them.</p>
            </CardHeader>
            <CardContent className="space-y-4">
              {success === 'display' && <div className="bg-green-50 text-green-600 p-3 rounded-md text-sm">Display setting saved!</div>}
              <Select value={appSettings.player_name_display || 'first_phone_masked'} onValueChange={handleDisplayChange} disabled={saving === 'display'}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="first">First Name</SelectItem>
                  <SelectItem value="first_last_initial">First Name + First Character of Last Name</SelectItem>
                  <SelectItem value="first_phone_masked">First Name + Mobile number (encrypted)</SelectItem>
                  <SelectItem value="first_phone_visible">First Name + Mobile number (visible)</SelectItem>
                  <SelectItem value="first_last">First Name + Last Name</SelectItem>
                  <SelectItem value="first_last_initial_phone_visible">First Name + First Character of Last Name + Mobile number (visible)</SelectItem>
                </SelectContent>
              </Select>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
