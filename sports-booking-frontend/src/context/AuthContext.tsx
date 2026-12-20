import { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { stopPush } from '@/lib/push';
import { api, leaveImpersonation, setLoginNotice } from '../services/api';
import { clearImpersonation, impersonationOwner, isImpersonating } from '@/lib/impersonation';

interface User {
  id: number;
  country_code?: string;
  user_code: string;
  first_name: string;
  last_name: string;
  name: string;
  display_name?: string | null;
  gender?: string | null;
  date_of_birth?: string | null;
  phone: string;
  email: string | null;
  notification_preference: string;
  sports: string[];
  locations: string[];
  sport_positions: Record<string, string[]>;
  currency: string;
  upi_id?: string;
  phone_verified: number;
  profile_pic: string;
  roles: string[];
  games_filter?: string;
  theme_pref?: string;
  created_at: string;
}

export interface StoredAccount {
  token: string;
  userId: number;
  name: string;
  phone: string;
  roles: string[];
}

interface RegisterData {
  first_name: string;
  last_name: string;
  phone: string;
  email?: string;
  password: string;
  notification_preference: string;
  sports: string[];
  locations: string[];
  sport_positions?: Record<string, string[]>;
}

interface AppSettings {
  payments_enabled: boolean;
  payment_surcharge_percent: number;
  payment_gateway_percent: number;
  payment_dev_share_percent: number;
  enabled_sports: string[];
  public_sports?: string[];
  sport_early_access?: Record<string, { id: number; name: string; phone: string }[]>;
  player_name_display: string;
}

interface AuthContextType {
  user: User | null;
  loading: boolean;
  login: (identifier: string, password: string) => Promise<void>;
  loginWithOTP: (phone: string, otp: string, countryCode?: string) => Promise<void>;
  requestOTP: (phone: string, countryCode?: string) => Promise<{ otp_demo?: string; new_user?: boolean }>;
  loginWithGoogle: (idToken: string) => Promise<void>;
  loginWithApple: (identityToken: string, givenName?: string | null, familyName?: string | null) => Promise<void>;
  register: (data: RegisterData) => Promise<void>;
  logout: () => void;
  refreshUser: () => Promise<void>;
  isAdmin: boolean;
  isModerator: boolean;
  isGroundManagement: boolean;
  isReceiver: boolean;
  isReadOnly: boolean;
  isGroundAdmin: boolean;
  // Active role switching
  activeRole: string;
  switchRole: (role: string) => void;
  // Multi-account support
  storedAccounts: StoredAccount[];
  switchAccount: (userId: number) => Promise<void>;
  addAccount: (phone: string, password: string) => Promise<void>;
  removeAccount: (userId: number) => void;
  isAddingAccount: boolean;
  setIsAddingAccount: (v: boolean) => void;
  // App-wide settings
  appSettings: AppSettings | null;
  refreshAppSettings: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const ACTIVE_ACCOUNT_KEY = 'active_account_id';
const ACTIVE_ROLE_KEY = 'active_role';
// Each account remembers its own last role, so switching back from an impersonated user restores it.
const roleKeyFor = (userId: number) => `active_role_${userId}`;

// Per-user account storage: each user has their own list of added accounts
function accountsKeyFor(userId: number): string {
  return `stored_accounts_${userId}`;
}

function getStoredAccountsFor(ownerUserId: number): StoredAccount[] {
  try {
    const raw = localStorage.getItem(accountsKeyFor(ownerUserId));
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveStoredAccountsFor(ownerUserId: number, accounts: StoredAccount[]) {
  localStorage.setItem(accountsKeyFor(ownerUserId), JSON.stringify(accounts));
}

// Migrate legacy shared storage to per-user storage on first load
function migrateLegacyAccounts() {
  const legacyKey = 'stored_accounts';
  const raw = localStorage.getItem(legacyKey);
  if (!raw) return;
  try {
    const accounts: StoredAccount[] = JSON.parse(raw);
    const activeId = localStorage.getItem(ACTIVE_ACCOUNT_KEY);
    if (activeId && accounts.length > 0) {
      const ownerId = parseInt(activeId, 10);
      // Store all OTHER accounts under the current user's key
      const others = accounts.filter(a => a.userId !== ownerId);
      if (others.length > 0) {
        saveStoredAccountsFor(ownerId, others);
      }
    }
    localStorage.removeItem(legacyKey);
  } catch {
    localStorage.removeItem(legacyKey);
  }
}

function upsertAccount(accounts: StoredAccount[], account: StoredAccount): StoredAccount[] {
  const idx = accounts.findIndex(a => a.userId === account.userId);
  if (idx >= 0) {
    accounts[idx] = account;
  } else {
    accounts.push(account);
  }
  return [...accounts];
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [storedAccounts, setStoredAccounts] = useState<StoredAccount[]>([]);
  const [isAddingAccount, setIsAddingAccount] = useState(false);
  const [activeRole, setActiveRole] = useState<string>(localStorage.getItem(ACTIVE_ROLE_KEY) || '');
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);

  const refreshAppSettings = async () => {
    try {
      const settings = await api.getAppSettings();
      setAppSettings(settings);
      if (settings.player_name_display) {
        localStorage.setItem('player_name_display', settings.player_name_display);
      }
    } catch {
      setAppSettings({ payments_enabled: false, payment_surcharge_percent: 2, payment_gateway_percent: 2, payment_dev_share_percent: 3, enabled_sports: ['soccer'], player_name_display: 'first_phone_masked' });
    }
  };

  const refreshUser = async () => {
    try {
      const prevAccountId = localStorage.getItem(ACTIVE_ACCOUNT_KEY);
      const profile = await api.getProfile();
      const saved = localStorage.getItem(roleKeyFor(profile.id))
        ?? (prevAccountId === String(profile.id) ? localStorage.getItem(ACTIVE_ROLE_KEY) : null);
      const role = saved && profile.roles.includes(saved) ? saved : (profile.roles[0] || 'user');
      setActiveRole(role);
      localStorage.setItem(ACTIVE_ROLE_KEY, role);
      localStorage.setItem(roleKeyFor(profile.id), role);
      setUser(profile);
      localStorage.setItem(ACTIVE_ACCOUNT_KEY, String(profile.id));

      // Update the added account's token in the owner's stored list
      // (so switching back works with a fresh token)
      const token = localStorage.getItem('token');
      if (token && profile) {
        const accounts = getStoredAccountsFor(profile.id);
        // Update stored accounts list for display
        setStoredAccounts(accounts);
      }
      // Fetch app settings once per session after login
      await refreshAppSettings();
    } catch (err) {
      if (isImpersonating() && !/impersonation was logged off/i.test((err as Error)?.message || '')) {
        await leaveImpersonation(true);
      }
      if (impersonationOwner()) {
        clearImpersonation();
        setLoginNotice('Your session has expired. Please sign in again.');
      }
      localStorage.removeItem('token');
      setUser(null);
      throw err;
    }
  };

  // Notice promptly when the impersonated user (or an admin) logs this impersonation off.
  useEffect(() => {
    if (!user || !isImpersonating()) return;
    const check = () => { if (document.visibilityState === 'visible') api.impersonationWhoami().catch(() => {}); };
    const timer = setInterval(check, 30000);
    document.addEventListener('visibilitychange', check);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', check); };
  }, [user]);

  useEffect(() => {
    migrateLegacyAccounts();
    const activeId = localStorage.getItem(ACTIVE_ACCOUNT_KEY);
    if (activeId) {
      setStoredAccounts(getStoredAccountsFor(parseInt(activeId, 10)));
    }
    const token = localStorage.getItem('token');
    if (token) {
      refreshUser().catch(() => {}).finally(() => setLoading(false));
    } else {
      setLoading(false);
    }
  }, []);

  const login = async (identifier: string, password: string) => {
    const res = await api.login({ identifier, password });
    clearImpersonation();
    localStorage.setItem('token', res.token);
    if (res.force_password_change) {
      localStorage.setItem('force_password_change', '1');
    } else {
      localStorage.removeItem('force_password_change');
    }
    await refreshUser();
    setIsAddingAccount(false);
  };

  const requestOTP = async (phone: string, countryCode?: string) => {
    const res = await api.requestOTP({ phone, country_code: countryCode });
    return res;
  };

  const loginWithOTP = async (phone: string, otp: string, countryCode?: string) => {
    const res = await api.verifyOTP({ phone, otp, country_code: countryCode });
    clearImpersonation();
    localStorage.setItem('token', res.token);
    localStorage.setItem('login_via', phone.includes('@') ? 'email' : 'phone');
    await refreshUser();
    setIsAddingAccount(false);
  };

  const loginWithGoogle = async (idToken: string) => {
    const res = await api.googleAuth({ id_token: idToken });
    clearImpersonation();
    localStorage.setItem('token', res.token);
    localStorage.setItem('login_via', 'email');
    await refreshUser();
    setIsAddingAccount(false);
  };

  const loginWithApple = async (identityToken: string, givenName?: string | null, familyName?: string | null) => {
    const res = await api.appleAuth({ identity_token: identityToken, given_name: givenName, family_name: familyName });
    clearImpersonation();
    localStorage.setItem('token', res.token);
    localStorage.setItem('login_via', 'email');
    await refreshUser();
    setIsAddingAccount(false);
  };

  const register = async (data: RegisterData) => {
    const res = await api.register(data);
    clearImpersonation();
    localStorage.setItem('token', res.token);
    await refreshUser();
    setIsAddingAccount(false);
  };

  const logout = () => {
    // Logging out of an impersonated account ends it and returns to the admin's own session.
    if (isImpersonating()) { void leaveImpersonation(true); return; }
    clearImpersonation();
    // Keep stored accounts intact so they persist on next login.
    // Just clear the active session.
    void stopPush();
    localStorage.removeItem('token');
    localStorage.removeItem(ACTIVE_ACCOUNT_KEY);
    setUser(null);
    setStoredAccounts([]);
  };

  const switchAccount = async (userId: number) => {
    if (!user) return;
    const ownerId = user.id;
    const accounts = getStoredAccountsFor(ownerId);
    const target = accounts.find(a => a.userId === userId);
    if (!target) return;

    const previousToken = localStorage.getItem('token');
    localStorage.setItem('token', target.token);
    localStorage.setItem(ACTIVE_ACCOUNT_KEY, String(userId));
    setLoading(true);
    try {
      await refreshUser();
    } catch {
      // Token may be expired — remove the stale account and restore previous token
      const updated = accounts.filter(a => a.userId !== userId);
      saveStoredAccountsFor(ownerId, updated);
      setStoredAccounts(updated);
      if (previousToken) {
        localStorage.setItem('token', previousToken);
        localStorage.setItem(ACTIVE_ACCOUNT_KEY, String(ownerId));
        await refreshUser().catch(() => {});
      }
    } finally {
      setLoading(false);
    }
  };

  const addAccount = async (phone: string, password: string) => {
    if (!user) return;
    const ownerId = user.id;
    // Login as the new account to get their token and profile
    const res = await api.login({ identifier: phone, password });
    const newToken = res.token;

    // Save the original token so we can restore on failure
    const originalToken = localStorage.getItem('token');

    // Temporarily set the new token to fetch the new user's profile
    localStorage.setItem('token', newToken);
    let newProfile;
    try {
      newProfile = await api.getProfile();
    } catch {
      // Restore original token on failure
      if (originalToken) {
        localStorage.setItem('token', originalToken);
      } else {
        localStorage.removeItem('token');
      }
      throw new Error('Failed to fetch added account profile');
    }

    // Store the new account under the OWNER's account list
    const accounts = getStoredAccountsFor(ownerId);
    const updated = upsertAccount(accounts, {
      token: newToken,
      userId: newProfile.id,
      name: `${newProfile.first_name} ${newProfile.last_name}`,
      phone: newProfile.phone,
      roles: newProfile.roles,
    });
    saveStoredAccountsFor(ownerId, updated);
    setStoredAccounts(updated);

    // Switch to the newly added account
    localStorage.setItem(ACTIVE_ACCOUNT_KEY, String(newProfile.id));
    setUser(newProfile);
    setIsAddingAccount(false);
  };

  const removeAccount = (userId: number) => {
    if (!user) return;
    const ownerId = user.id;
    const accounts = getStoredAccountsFor(ownerId).filter(a => a.userId !== userId);
    saveStoredAccountsFor(ownerId, accounts);
    setStoredAccounts(accounts);
  };

  // Determine effective role: use activeRole if set and valid, otherwise highest role
  const effectiveRole = activeRole && user?.roles.includes(activeRole) ? activeRole : (user?.roles[0] || 'user');

  // Set activeRole on user load if not set
  useEffect(() => {
    if (user && (!activeRole || !user.roles.includes(activeRole))) {
      const defaultRole = user.roles[0] || 'user';
      setActiveRole(defaultRole);
      localStorage.setItem(ACTIVE_ROLE_KEY, defaultRole);
      localStorage.setItem(roleKeyFor(user.id), defaultRole);
    }
  }, [user]);

  const switchRole = (role: string) => {
    if (user?.roles.includes(role)) {
      setActiveRole(role);
      localStorage.setItem(ACTIVE_ROLE_KEY, role);
      localStorage.setItem(roleKeyFor(user.id), role);
    }
  };

  // Role checks based on active role
  const isAdmin = effectiveRole === 'admin';
  const isModerator = effectiveRole === 'moderator' || effectiveRole === 'admin';
  const isGroundManagement = effectiveRole === 'ground_management' || effectiveRole === 'admin';
  const isReadOnly = effectiveRole === 'readonly';
  const isGroundAdmin = effectiveRole === 'ground_admin';
  const isReceiver = effectiveRole === 'payment_receiver';

  return (
    <AuthContext.Provider value={{
      user, loading, login, loginWithOTP, requestOTP, loginWithGoogle, loginWithApple,
      register, logout, refreshUser, isAdmin, isModerator, isGroundManagement, isReceiver, isReadOnly, isGroundAdmin,
      activeRole: effectiveRole, switchRole,
      storedAccounts, switchAccount, addAccount, removeAccount,
      isAddingAccount, setIsAddingAccount,
      appSettings, refreshAppSettings,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}
