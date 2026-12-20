import { AppearanceControl } from '@/components/AppearanceControl';
import { useEffect, useState, type ReactNode } from 'react';
import { ChevronRight, Settings, RefreshCw, ArrowRightLeft, UserPlus, Share2, Info, LogOut, Trophy, Bell, MapPin, Search, Check } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { api } from '@/services/api';
import { Avatar, PageBody, roleDisplayNames } from '@/components/AppShell';
import { formatPhone } from '@/lib/phone';
import { maskedPhoneText } from '@/lib/player';
import { WhatsNew } from '@/components/WhatsNew';
import { AboutDialog } from '@/components/AboutDialog';
import { ShareDialog } from '@/components/InviteDialog';
import { inviteUrl, installMessage, type AppLinks } from '@/lib/invite';
import ImpersonateDialog from '../components/ImpersonateDialog';
import { impersonatedAccounts, impersonationOwner, switchToImpersonated, backToOwner, type ImpUser } from '../lib/impersonation';

interface Props { onNavigate: (page: string) => void }

function Row({ icon: Icon, label, hint, onClick, danger, testid, right }: {
  icon: typeof Settings; label: string; hint?: string; onClick: () => void; danger?: boolean; testid?: string; right?: ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} data-testid={testid}
      className="flex min-h-[56px] w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-bg active:bg-surface-2">
      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${danger ? 'bg-danger-soft text-danger' : 'bg-success-soft text-primary'}`}><Icon size={18} /></span>
      <span className="min-w-0 flex-1">
        <span className={`block text-[15px] font-semibold ${danger ? 'text-danger' : ''}`}>{label}</span>
        {hint && <span className="block truncate text-xs text-muted">{hint}</span>}
      </span>
      {right ?? (!danger && <ChevronRight size={18} className="text-muted" />)}
    </button>
  );
}

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="flex flex-col gap-2">
    <h2 className="px-1 text-xs font-bold uppercase tracking-wider text-muted">{title}</h2>
    <div className="divide-y divide-line overflow-hidden rounded-[20px] border border-border bg-surface shadow-soft">{children}</div>
  </section>
);

const firstAndPhone = (name: string, phone?: string) => {
  const masked = maskedPhoneText(phone);
  return masked ? `${(name || '').split(' ')[0]} - ${masked}` : (name || '').split(' ')[0];
};

export default function MePage({ onNavigate }: Props) {
  const { user, logout, isAdmin, isModerator, isGroundManagement, isReceiver, isGroundAdmin, activeRole, switchRole, storedAccounts, switchAccount } = useAuth();
  const [showAbout, setShowAbout] = useState(false);
  const [showRefer, setShowRefer] = useState(false);
  const [appLinks, setAppLinks] = useState<AppLinks | null>(null);
  const [showImpersonate, setShowImpersonate] = useState(false);
  const [open, setOpen] = useState<'role' | 'user' | 'imp' | null>(null);
  const [who, setWho] = useState<{ user: ImpUser | null; impersonator: ImpUser | null; can_impersonate?: boolean } | null>(null);
  const [hasGround, setHasGround] = useState(true);
  const staff = isAdmin || isModerator || isGroundAdmin || isGroundManagement || isReceiver;
  useEffect(() => { api.impersonationWhoami().then(setWho).catch(() => {}); }, [user?.id]);
  useEffect(() => {
    if (showRefer && !appLinks) api.getAppLinks().then(setAppLinks).catch(() => setAppLinks({ play_store_url: '', app_store_url: '' }));
  }, [showRefer, appLinks]);
  // A brand-new player (no ground joined, no game played) has nothing in Hall of Fame yet.
  useEffect(() => {
    if (staff) { setHasGround(true); return; }
    api.getMyGroundsForNotifications().then((g: unknown[]) => setHasGround(g.length > 0)).catch(() => setHasGround(true));
  }, [staff, user?.id]);

  const impAccounts = impersonatedAccounts();
  const impOwner = impersonationOwner();
  const otherAccounts = storedAccounts.filter(a => a.userId !== user?.id);
  const name = `${user?.first_name || ''} ${user?.last_name || ''}`.trim() || user?.name || 'User';
  const contact = (localStorage.getItem('login_via') === 'email' || !user?.phone) ? (user?.email || formatPhone(user?.phone)) : formatPhone(user?.phone);
  const toggle = (k: 'role' | 'user' | 'imp') => setOpen(o => (o === k ? null : k));
  const sub = 'flex min-h-[48px] w-full items-center gap-3 bg-bg px-6 py-2 text-left text-sm hover:bg-surface-2 disabled:opacity-70';

  return (
    <PageBody className="flex max-w-[760px] flex-col gap-5">
      {showAbout && <AboutDialog onClose={() => setShowAbout(false)} />}
      {showImpersonate && <ImpersonateDialog onClose={() => setShowImpersonate(false)} />}
      {showRefer && <ShareDialog title="Refer a friend" onClose={() => setShowRefer(false)}
        tabs={[{ key: 'install', label: 'Install app', text: installMessage(appLinks, inviteUrl(user?.id)), qrUrl: inviteUrl(user?.id) }]} />}

      <h1 className="font-display text-2xl font-bold">Profile</h1>
      <div className="flex items-center gap-4 rounded-3xl bg-hero p-5 text-on-hero" data-testid="me-card">
        <Avatar name={name} pic={user?.profile_pic} size={64} className="border-2 border-on-hero/80 bg-surface !text-primary" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-xl font-bold" data-testid="menu-user">{name}</p>
          <p className="truncate text-sm text-on-hero/80">{contact}</p>
          <span className="mt-2 inline-block rounded-full bg-accent px-2.5 py-0.5 text-xs font-bold text-on-accent" data-testid="menu-role">
            {roleDisplayNames[activeRole] || activeRole}
          </span>
          {who?.impersonator && <span className="ml-2 text-xs text-on-hero/80">by {who.impersonator.name.split(' ')[0]}</span>}
        </div>
      </div>

      <Group title="Account">
        <Row icon={Settings} label="Settings" hint="Name, photo, mobile number, sports" onClick={() => onNavigate('profile')} testid="me-settings" />
        {user && user.roles.length > 1 && (
          <>
            <Row icon={RefreshCw} label="Switch role" hint={`Now: ${roleDisplayNames[activeRole] || activeRole}`} onClick={() => toggle('role')} testid="me-switch-role" />
            {open === 'role' && user.roles.map(role => (
              <button key={role} type="button" className={`${sub} ${role === activeRole ? 'font-bold text-primary' : ''}`}
                onClick={() => { switchRole(role); setOpen(null); }}>
                <span className={`h-2.5 w-2.5 rounded-full ${role === activeRole ? 'bg-primary' : 'bg-border'}`} />
                {roleDisplayNames[role] || role}
                {role === activeRole && <Check size={16} className="ml-auto" />}
              </button>
            ))}
          </>
        )}
        {otherAccounts.length > 0 && (
          <>
            <Row icon={ArrowRightLeft} label="Switch account" hint={`${storedAccounts.length} accounts signed in`} onClick={() => toggle('user')} />
            {open === 'user' && otherAccounts.map(a => (
              <button key={a.userId} type="button" className={sub} onClick={() => switchAccount(a.userId)}>
                <Avatar name={a.name} size={28} />
                <span className="min-w-0 flex-1 truncate">{firstAndPhone(a.name, a.phone)}</span>
                <span className="text-xs text-muted">{a.roles.map(r => roleDisplayNames[r] || r).join(', ')}</span>
              </button>
            ))}
          </>
        )}
        {impAccounts.length === 0 ? (who?.can_impersonate && (
          <Row icon={UserPlus} label="Impersonate user" hint="See the app as another player" onClick={() => setShowImpersonate(true)} testid="menu-impersonate" />
        )) : (
          <>
            <Row icon={ArrowRightLeft} label="Switch user" hint="Impersonated accounts" onClick={() => toggle('imp')} testid="menu-switch-user" />
            {open === 'imp' && (
              <>
                <button type="button" className={sub} onClick={() => setShowImpersonate(true)}><UserPlus size={16} /> Impersonate new user</button>
                {impOwner && (
                  <button type="button" className={sub} onClick={backToOwner} disabled={!who?.impersonator}>
                    {impOwner.name} ({impOwner.role}){!who?.impersonator && <span className="ml-auto text-xs text-primary">(You, active)</span>}
                  </button>
                )}
                {impAccounts.map(a => (
                  <button key={a.id} type="button" className={sub} onClick={() => switchToImpersonated(a.id)} disabled={who?.user?.id === a.id}>
                    {a.name} ({a.role}){who?.user?.id === a.id && <span className="ml-auto text-xs text-primary">(Active)</span>}
                  </button>
                ))}
              </>
            )}
          </>
        )}
      </Group>

      <Group title="Play">
        {hasGround && <Row icon={Trophy} label="Hall of Fame" hint="Rankings and Player of the Day" onClick={() => onNavigate('hall-of-fame')} />}
        <Row icon={MapPin} label="Grounds" hint="Find grounds and their moderators" onClick={() => onNavigate('search-grounds')} />
        <Row icon={Search} label="Find games" onClick={() => onNavigate('game-search')} />
        <Row icon={Bell} label="Alert settings" hint="Notifications, my grounds and slots" onClick={() => onNavigate('notification-settings')} />
      </Group>

      <Group title="Appearance">
        <div className="p-3"><AppearanceControl /></div>
      </Group>

      <Group title="App">
        <Row icon={Share2} label="Refer a friend" onClick={() => setShowRefer(true)} testid="refer-friend" />
        <Row icon={Info} label="About" onClick={() => setShowAbout(true)} right={<span className="flex items-center gap-2"><WhatsNew /><ChevronRight size={18} className="text-muted" /></span>} />
        <Row icon={LogOut} label="Log out" onClick={logout} danger testid="logout" />
      </Group>
    </PageBody>
  );
}
