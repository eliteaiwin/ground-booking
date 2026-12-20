import { useEffect, useState, type ReactNode } from 'react';
import { ChevronRight, Plus, CalendarDays, Search, Users, MapPin, BarChart3, Trophy, FileText, Wallet, SlidersHorizontal, Shield } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { api } from '@/services/api';
import { PageBody, roleDisplayNames } from '@/components/AppShell';
import { formatMoney, currencySymbol } from '@/lib/currency';
import { istDays } from '@/lib/gameCard';

interface Props { onNavigate: (page: string) => void }
interface Tool { page: string; label: string; hint: string; icon: typeof Plus; show: boolean; testid?: string }

export default function ManagePage({ onNavigate }: Props) {
  const { user, isAdmin, isModerator, isGroundManagement, isGroundAdmin, isReceiver, activeRole } = useAuth();
  const [weekGames, setWeekGames] = useState<number | null>(null);
  const [pending, setPending] = useState<number | null>(null);
  const [users, setUsers] = useState<number | null>(null);
  const canCreate = isAdmin || isModerator || isGroundManagement;
  const currency = currencySymbol(user?.currency);

  useEffect(() => {
    const days = istDays(7);
    api.listGames().then((gs: { game_date: string; status: string }[]) =>
      setWeekGames(gs.filter(g => g.game_date >= days[0].ymd && g.game_date <= days[6].ymd && g.status !== 'cancelled').length)).catch(() => {});
    if (isAdmin || isModerator) {
      api.paymentSummary({}).then((d: { per_game?: { total_pending: number; game_status: string }[] }) =>
        setPending((d.per_game || []).filter(g => g.game_status === 'completed').reduce((s, g) => s + (g.total_pending || 0), 0))).catch(() => {});
    }
    if (isAdmin || isGroundAdmin) api.listUsers().then((u: unknown[]) => setUsers(u.length)).catch(() => {});
  }, [activeRole]); // eslint-disable-line react-hooks/exhaustive-deps

  const groups: { title: string; tools: Tool[] }[] = [
    { title: 'Games', tools: [
      { page: 'create-game', label: 'New game', hint: 'Create a single game', icon: Plus, show: canCreate, testid: 'manage-new-game' },
      { page: 'create-series', label: 'New series', hint: 'Weekly repeating games', icon: CalendarDays, show: canCreate },
      { page: 'game-search', label: 'Find games', hint: 'Search every game', icon: Search, show: true },
    ] },
    { title: 'People', tools: [
      { page: 'manage-users', label: 'Users', hint: 'Edit, roles, disable', icon: Users, show: isAdmin || isGroundAdmin, testid: 'manage-users' },
    ] },
    { title: 'Grounds', tools: [
      { page: 'ground-management', label: 'Ground management', hint: 'Schedule, members, moderators', icon: BarChart3, show: isGroundManagement || isModerator },
      { page: 'moderator-screens', label: 'Locations', hint: 'Cities and grounds', icon: MapPin, show: isAdmin || isModerator },
    ] },
    { title: 'Money', tools: [
      { page: 'admin-summary', label: 'Payment summary', hint: 'Paid and pending by game', icon: Trophy, show: isAdmin },
      { page: 'backend-settlement', label: 'Settlement', hint: 'Settle ground costs', icon: FileText, show: isAdmin || isModerator },
      { page: 'payment-receivers', label: 'Payment receivers', hint: 'Who collects payments', icon: Wallet, show: isAdmin || isGroundManagement, testid: 'nav-payment-receivers' },
      { page: 'dashboard', label: 'My wallet games', hint: 'Payments to my wallet (on Home)', icon: Wallet, show: isReceiver },
    ] },
    { title: 'Settings', tools: [
      { page: 'moderator-preferences', label: 'Preferences', hint: 'Sports, rules, defaults', icon: SlidersHorizontal, show: isAdmin || isModerator },
      { page: 'admin-screens', label: 'Admin', hint: 'App settings and data', icon: Shield, show: isAdmin },
    ] },
  ].map(g => ({ ...g, tools: g.tools.filter(t => t.show) })).filter(g => g.tools.length > 0);

  const Figure = ({ label, value }: { label: string; value: ReactNode }) => (
    <div className="flex flex-1 flex-col gap-1 rounded-2xl border border-line bg-white p-3.5 shadow-soft md:p-5">
      <span className="font-display text-[22px] font-bold md:text-[28px]">{value ?? '–'}</span>
      <span className="text-xs text-muted md:text-sm">{label}</span>
    </div>
  );

  return (
    <PageBody className="flex flex-col gap-5">
      <div className="flex items-center gap-3">
        <h1 className="flex-1 font-display text-2xl font-bold">Manage</h1>
        <span className="rounded-full bg-brand-deep px-3 py-1 text-xs font-bold uppercase tracking-wide text-brand-lime" data-testid="manage-role">
          {roleDisplayNames[activeRole] || activeRole}
        </span>
      </div>
      <div className="flex gap-2.5 md:gap-4" data-testid="manage-figures">
        <Figure label="Games this week" value={weekGames} />
        <Figure label="Pending (played games)" value={pending === null ? null : formatMoney(Math.round(pending).toLocaleString('en-IN'), currency)} />
        <Figure label="Users" value={users} />
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {groups.map(g => (
          <section key={g.title} className="flex flex-col gap-2" data-testid={`manage-group-${g.title.toLowerCase()}`}>
            <h2 className="px-1 text-xs font-bold uppercase tracking-wider text-muted">{g.title}</h2>
            <div className="divide-y divide-line overflow-hidden rounded-[20px] border border-line bg-white shadow-soft">
              {g.tools.map(t => (
                <button key={t.page + t.label} type="button" onClick={() => onNavigate(t.page)} data-testid={t.testid}
                  className="flex min-h-[60px] w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-canvas active:bg-[#E8EDE8]">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#EAF4EC] text-brand-deep"><t.icon size={19} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-semibold">{t.label}</span>
                    <span className="block truncate text-xs text-muted">{t.hint}</span>
                  </span>
                  <ChevronRight size={18} className="text-[#8A958E]" />
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </PageBody>
  );
}
