import { getPref, setPref } from '@/lib/theme';
import { useEffect, useState, type ReactNode } from 'react';
import { Home, CalendarDays, MessageCircle, CreditCard, User, Shield, Bell } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { api } from '@/services/api';

type NavKey = 'dashboard' | 'games' | 'chat' | 'my-payments' | 'me' | 'manage';

const SECTION: Record<string, NavKey> = {
  dashboard: 'dashboard',
  games: 'games', 'game-detail': 'games', 'create-game': 'games', 'create-series': 'games', 'game-search': 'games', notifications: 'games',
  chat: 'chat',
  'my-payments': 'my-payments',
  me: 'me', profile: 'me', 'notification-settings': 'me', 'search-grounds': 'me', 'hall-of-fame': 'me',
  manage: 'manage', 'admin-summary': 'manage', 'manage-users': 'manage', 'moderator-preferences': 'manage', 'moderator-screens': 'manage',
  'admin-screens': 'manage', 'backend-settlement': 'manage', 'ground-management': 'manage', 'payment-receivers': 'manage',
};

export const roleDisplayNames: Record<string, string> = {
  admin: 'Admin', ground_admin: 'Ground Admin', ground_management: 'Ground Management', payment_receiver: 'Payment Receiver',
  moderator: 'Moderator', user: 'Player', readonly: 'Player (read only)',
};

export const initials = (name?: string | null) =>
  (name || '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('') || 'U';

export function Avatar({ name, pic, size = 44, className = '' }: { name?: string | null; pic?: string | null; size?: number; className?: string }) {
  return pic
    ? <img src={api.getProfilePicUrl(pic)} alt="" className={`shrink-0 rounded-full object-cover ${className}`} style={{ width: size, height: size }} />
    : <div className={`flex shrink-0 items-center justify-center rounded-full bg-hero font-bold text-on-hero ${className}`}
        style={{ width: size, height: size, fontSize: size * 0.36 }}>{initials(name)}</div>;
}

/** Who may open Manage: the same roles that had admin tools on the old home grid. */
export function useCanManage() {
  const { isAdmin, isModerator, isGroundManagement, isGroundAdmin, isReceiver } = useAuth();
  return isAdmin || isModerator || isGroundManagement || isGroundAdmin || isReceiver;
}

/** Live unread counts for the bell and chat. */
export function useUnread() {
  const { user, isReadOnly, activeRole } = useAuth();
  useEffect(() => {
    const p = user?.theme_pref;
    if ((p === 'light' || p === 'dark' || p === 'system') && p !== getPref()) setPref(p);
  }, [user?.theme_pref]);
  const showChat = !isReadOnly && activeRole !== 'ground_management';
  const [notifs, setNotifs] = useState(0);
  const [chat, setChat] = useState(0);
  useEffect(() => {
    if (!user) return;
    const load = () => {
      api.getNotifications().then((n: { is_read: boolean }[]) => setNotifs(n.filter(x => !x.is_read).length)).catch(() => {});
      if (showChat) api.getChatUnread().then(r => setChat(r.total)).catch(() => {});
    };
    load();
    const t = setInterval(load, 30000);
    window.addEventListener('notifications-changed', load);
    return () => { clearInterval(t); window.removeEventListener('notifications-changed', load); };
  }, [user?.id, activeRole, showChat]); // eslint-disable-line react-hooks/exhaustive-deps
  return { notifs, chat, showChat };
}

const Count = ({ n, className = '' }: { n: number; className?: string }) => n > 0
  ? <span className={`flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-danger px-1 text-[11px] font-bold leading-none text-on-danger ${className}`}>{n > 99 ? '99+' : n}</span>
  : null;

interface Props { page: string; onNavigate: (page: string) => void; children: ReactNode }

export function AppShell({ page, onNavigate, children }: Props) {
  const { user, activeRole, isReadOnly } = useAuth();
  const canManage = useCanManage();
  const { notifs, chat, showChat } = useUnread();
  const active = SECTION[page] || 'dashboard';
  const name = `${user?.first_name || ''} ${user?.last_name || ''}`.trim() || user?.name || '';

  const items: { key: NavKey; label: string; icon: typeof Home; badge?: number }[] = [
    { key: 'dashboard', label: 'Home', icon: Home },
    { key: 'games', label: 'Games', icon: CalendarDays },
    ...(showChat ? [{ key: 'chat' as const, label: 'Chat', icon: MessageCircle, badge: chat }] : []),
    ...(!isReadOnly ? [{ key: 'my-payments' as const, label: 'Payments', icon: CreditCard }] : []),
    { key: 'me', label: 'Profile', icon: User },
  ];
  const tabs = canManage ? [...items, { key: 'manage' as const, label: 'Manage', icon: Shield }] : items;
  const go = (k: NavKey) => { onNavigate(k); window.scrollTo({ top: 0 }); };

  return (
    <div className="min-h-screen bg-bg font-sans text-text" data-testid="app-shell">
      {/* ≥1280px: dark-green sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[248px] flex-col bg-hero px-4 pb-4 pt-6 text-on-hero xl:flex" data-testid="sidebar">
        <button type="button" onClick={() => go('dashboard')} className="mb-8 flex items-center gap-3 px-2 text-left">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent font-display text-lg font-bold text-on-accent">E</span>
          <span className="font-display text-[17px] font-bold leading-tight">Elite Turf<br />Booking</span>
        </button>
        <nav className="flex flex-col gap-1">
          {items.map(({ key, ...it }) => <SideLink key={key} {...it} on={active === key} onClick={() => go(key)} />)}
        </nav>
        {canManage && (
          <>
            <p className="mb-2 mt-7 px-3 text-[11px] font-bold uppercase tracking-wider text-on-hero/70">Admin</p>
            <SideLink label="Manage" icon={Shield} on={active === 'manage'} onClick={() => go('manage')} />
          </>
        )}
        <button type="button" onClick={() => go('me')} data-testid="sidebar-user"
          className="mt-auto flex items-center gap-3 rounded-2xl bg-on-hero/10 p-3 text-left transition-colors hover:bg-on-hero/15">
          <Avatar name={name} pic={user?.profile_pic} size={40} className="border-2 border-on-hero/80 bg-surface !text-primary" />
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold">{name}</span>
            <span className="block truncate text-xs text-on-hero/70">{roleDisplayNames[activeRole] || activeRole}</span>
          </span>
        </button>
      </aside>

      {/* 768–1279px: top navigation */}
      <div role="banner" className="sticky top-0 z-30 hidden border-b border-on-hero/10 bg-hero text-on-hero md:block xl:hidden" data-testid="topnav"
        style={{ paddingTop: 'var(--sat, 0px)' }}>
        <div className="mx-auto flex h-16 max-w-[1160px] items-center gap-2 px-6">
          <button type="button" onClick={() => go('dashboard')} className="mr-4 flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-accent font-display font-bold text-on-accent">E</span>
            <span className="font-display font-bold">Elite Turf</span>
          </button>
          <nav className="flex min-w-0 flex-1 items-center gap-1">
            {tabs.filter(t => t.key !== 'me').map(it => (
              <button key={it.key} type="button" onClick={() => go(it.key)} aria-current={active === it.key ? 'page' : undefined}
                className={`relative flex h-11 items-center gap-2 rounded-xl px-3 text-sm font-semibold transition-colors ${active === it.key ? 'bg-on-hero/15 text-on-hero' : 'text-on-hero/80 hover:bg-on-hero/10'}`}>
                <it.icon size={18} />{it.label}<Count n={it.badge || 0} />
              </button>
            ))}
          </nav>
          <button type="button" aria-label="Notifications" onClick={() => onNavigate('notifications')}
            className="relative flex h-11 w-11 items-center justify-center rounded-full hover:bg-on-hero/10">
            <Bell size={20} /><Count n={notifs} className="absolute right-1 top-1" />
          </button>
          <button type="button" aria-label="Profile" onClick={() => go('me')} className="rounded-full p-0.5 hover:bg-on-hero/10">
            <Avatar name={name} pic={user?.profile_pic} size={38} className="border-2 border-on-hero/80" />
          </button>
        </div>
      </div>

      <main className={page === 'chat' ? 'xl:ml-[248px]' : 'pb-[calc(84px+var(--sab,0px))] md:pb-10 xl:ml-[248px]'}>{children}</main>

      {/* < 768px: bottom tab bar */}
      <nav className="fixed inset-x-0 bottom-0 z-30 flex items-center justify-around border-t border-border bg-surface md:hidden" data-testid="tabbar"
        style={{ paddingBottom: 'max(6px, var(--sab, 0px))' }}>
        {tabs.map(it => (
          <button key={it.key} type="button" onClick={() => go(it.key)} aria-current={active === it.key ? 'page' : undefined}
            data-testid={`tab-${it.key}`}
            className={`relative flex h-[60px] min-w-[56px] flex-1 flex-col items-center justify-center gap-1 text-[12px] font-semibold active:bg-bg ${active === it.key ? 'text-primary' : 'text-muted'}`}>
            <it.icon size={22} strokeWidth={active === it.key ? 2.4 : 2} />
            <span>{it.label}</span>
            <Count n={it.badge || 0} className="absolute left-1/2 top-1.5 ml-2" />
          </button>
        ))}
      </nav>
    </div>
  );
}

function SideLink({ label, icon: Icon, on, onClick, badge }: { label: string; icon: typeof Home; on: boolean; onClick: () => void; badge?: number }) {
  return (
    <button type="button" onClick={onClick} aria-current={on ? 'page' : undefined} data-testid={`side-${label.toLowerCase()}`}
      className={`flex h-11 items-center gap-3 rounded-xl px-3 text-[15px] font-semibold transition-colors ${on ? 'bg-surface text-primary' : 'text-on-hero/90 hover:bg-on-hero/10'}`}>
      <Icon size={19} /><span className="flex-1 text-left">{label}</span><Count n={badge || 0} />
    </button>
  );
}

/** Centred page column: 1160px max on desktop. */
export function PageBody({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-[1160px] px-4 py-4 md:px-6 md:py-6 xl:px-8 ${className}`}>{children}</div>;
}
