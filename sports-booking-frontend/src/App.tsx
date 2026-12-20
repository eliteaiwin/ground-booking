import { useState, useEffect, useRef } from 'react';

type NavState = { page: string; gameId: number | null; depth: number } | null;
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import LoginPage from './pages/LoginPage';
import RegisterPage from './pages/RegisterPage';
import Dashboard from './pages/Dashboard';
import GameDetail from './pages/GameDetail';
import CreateGame from './pages/CreateGame';
import CreateSeries from './pages/CreateSeries';
import MyPayments from './pages/MyPayments';
import AdminSummary from './pages/AdminSummary';
import ManageUsers from './pages/ManageUsers';
import ProfilePage from './pages/ProfilePage';
import ModeratorPreferences from './pages/ModeratorPreferences';
import ModeratorScreens from './pages/ModeratorScreens';
import AdminScreens from './pages/AdminScreens';
import SearchGrounds from './pages/SearchGrounds';
import BackendSettlement from './pages/BackendSettlement';
import GameSearch from './pages/GameSearch';
import GroundManagement from './pages/GroundManagement';
import HallOfFame from './pages/HallOfFame';
import PaymentReceivers from './pages/PaymentReceivers';
import NotificationSettings from './pages/NotificationSettings';
import ChatPage from './pages/ChatPage';
import MePage from './pages/MePage';
import ManagePage from './pages/ManagePage';
import { AppShell } from '@/components/AppShell';
import { BrandMark } from './pages/LoginPage';
import OnboardingProfile from './pages/OnboardingProfile';
import ForgotPassword from './pages/ForgotPassword';
import DeleteAccount from './pages/DeleteAccount';
import { api } from './services/api';
import { gameIdFromOrderId } from './lib/cashfree';
import { captureInviteFromUrl, takePendingJoinGame } from '@/lib/invite';
import { GetAppBanner } from '@/components/GetAppBanner';
import { DialogHost } from '@/lib/dialogs';
import { ImpersonationBanner } from '@/components/ImpersonationBanner';
import { initPush } from '@/lib/push';
import { notify } from '@/lib/dialogs';

const PAGES = ['dashboard', 'game-detail', 'create-game', 'create-series', 'my-payments', 'admin-summary', 'manage-users', 'profile', 'moderator-preferences', 'moderator-screens', 'admin-screens', 'search-grounds', 'backend-settlement', 'game-search', 'ground-management', 'hall-of-fame', 'notification-settings', 'payment-receivers', 'chat', 'games', 'notifications', 'me', 'manage'] as const;
type Page = typeof PAGES[number];

// Each screen has its own address (/game/12, /my-payments), so links and refreshes open the same screen.
const routeFromUrl = (): { page: Page; gameId: number | null } => {
  const path = window.location.pathname.replace(/^\/+|\/+$/g, '');
  const game = path.match(/^game\/(\d+)$/);
  if (game) return { page: 'game-detail', gameId: Number(game[1]) };
  const page = PAGES.find(p => p === path && p !== 'game-detail');
  return { page: page || 'dashboard', gameId: null };
};
const urlFor = (page: Page, gameId: number | null) =>
  page === 'dashboard' ? '/' : page === 'game-detail' ? (gameId ? `/game/${gameId}` : '/') : `/${page}`;
const initialRoute = routeFromUrl();

function AppContent() {
  const { user, loading, isAddingAccount, setIsAddingAccount } = useAuth();
  const [authMode, setAuthMode] = useState<'login' | 'register' | 'forgot-password'>('login');
  const [currentPage, setCurrentPage] = useState<Page>(initialRoute.page);
  const [selectedGameId, setSelectedGameId] = useState<number | null>(initialRoute.gameId);
  const deepLinked = useRef(initialRoute.page !== 'dashboard');
  const [gameOpenTab, setGameOpenTab] = useState('');
  const [chatGameId, setChatGameId] = useState<number | null>(null);
  const [forcePasswordChange, setForcePasswordChange] = useState(
    () => localStorage.getItem('force_password_change') === '1'
  );

  // Each screen opened from the Dashboard gets a browser-history entry, so the iPhone edge swipe
  // and Android Back button return to the previous screen; returning to the Dashboard unwinds them all.
  useEffect(() => {
    if (!user) return;
    const st = window.history.state as NavState;
    if (deepLinked.current) {
      deepLinked.current = false;
      window.history.replaceState({ page: currentPage, gameId: selectedGameId, depth: 0 }, '', urlFor(currentPage, selectedGameId));
      return;
    }
    if (currentPage === 'dashboard') {
      if (st?.depth) window.history.go(-st.depth);
      else if (window.location.pathname !== '/') window.history.replaceState(null, '', '/');
      return;
    }
    if (st?.page === currentPage && st?.gameId === selectedGameId) return;
    window.history.pushState({ page: currentPage, gameId: selectedGameId, depth: (st?.depth || 0) + 1 }, '', urlFor(currentPage, selectedGameId));
  }, [currentPage, selectedGameId, user]);

  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const st = e.state as NavState;
      setGameOpenTab('');
      setCurrentPage((st?.page as Page) || 'dashboard');
      setSelectedGameId(st?.gameId ?? null);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Esc closes the top pop-up (dialogs built from a fixed overlay; Radix dialogs handle Esc themselves).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return;
      const overlays = Array.from(document.querySelectorAll<HTMLElement>('div.fixed.inset-0'));
      const top = overlays[overlays.length - 1];
      if (!top) return;
      const headerButtons = top.querySelector('.border-b')?.querySelectorAll<HTMLElement>('button');
      const close = top.querySelector<HTMLElement>('[data-close], button[aria-label="Close"]')
        || (headerButtons && headerButtons[headerButtons.length - 1]);
      if (close) close.click();
      else { top.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); top.click(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // Sync forcePasswordChange state when localStorage changes after login
  useEffect(() => {
    if (user && !loading) {
      setForcePasswordChange(localStorage.getItem('force_password_change') === '1');
    }
  }, [user, loading]);

  // Reset to login screen whenever user logs out
  useEffect(() => {
    if (!user && !loading) {
      setAuthMode('login');
    }
  }, [user, loading]);

  // Opened from an invite link (?join=<gameId>): open that game once logged in
  useEffect(() => {
    if (!user || loading) return;
    const gameId = takePendingJoinGame();
    if (gameId) {
      setSelectedGameId(gameId);
      setCurrentPage('game-detail');
    }
  }, [user, loading]);

  // Phone push: register this device, and open the game (or its payment details) when a push is tapped
  useEffect(() => {
    if (!user || loading) return;
    void initPush(({ gameId, open }) => {
      setGameOpenTab(open);
      setSelectedGameId(gameId);
      setCurrentPage('game-detail');
    });
  }, [user, loading]);

  // Returning from the Cashfree payment page (?cf_order=...)
  useEffect(() => {
    if (!user || loading) return;
    const orderId = new URLSearchParams(window.location.search).get('cf_order');
    if (!orderId) return;
    window.history.replaceState(null, '', window.location.pathname);
    const gameId = gameIdFromOrderId(orderId);
    api.verifyPaymentOrder(orderId)
      .then((r: { status: string }) => {
        notify(r.status === 'paid'
          ? 'Payment received. Thank you!'
          : 'Payment not completed yet. If money was deducted, it will update automatically.');
      })
      .catch(() => {})
      .finally(() => {
        if (gameId) {
          setSelectedGameId(gameId);
          setCurrentPage('game-detail');
        }
      });
  }, [user, loading]);

  if (loading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-bg">
        <div className="animate-pulse"><BrandMark /></div>
        <p className="text-sm text-muted">Loading...</p>
      </div>
    );
  }

  if (!user) {
    if (authMode === 'forgot-password') {
      return <ForgotPassword onBack={() => setAuthMode('login')} />;
    }
    if (authMode === 'login') {
      return <LoginPage onSwitchToRegister={() => setAuthMode('register')} onForgotPassword={() => setAuthMode('forgot-password')} />;
    }
    return <RegisterPage onSwitchToLogin={() => setAuthMode('login')} />;
  }

  // Force password change / first-time profile flow
  if (forcePasswordChange) {
    return (
      <OnboardingProfile
        onComplete={() => {
          setForcePasswordChange(false);
          localStorage.removeItem('force_password_change');
        }}
      />
    );
  }

  // "Add User" mode — show login form as overlay so user can log in as another account
  if (isAddingAccount) {
    return (
      <div className="relative">
        <div className="fixed inset-0 bg-scrim/50 z-50 flex items-center justify-center p-4">
          <div className="bg-surface rounded-2xl w-full max-w-md max-h-[90vh] overflow-y-auto relative">
            <button
              onClick={() => setIsAddingAccount(false)}
              className="absolute top-3 right-3 z-10 p-1 rounded-full hover:bg-surface-2 text-muted"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
            <div className="p-4 border-b bg-success-soft rounded-t-2xl">
              <h3 className="text-lg font-bold text-primary">Add Another Account</h3>
              <p className="text-sm text-primary">Log in with a different account to switch between users</p>
            </div>
            <LoginPage onSwitchToRegister={() => {}} isAddUserMode />
          </div>
        </div>
      </div>
    );
  }

  const navigate = (page: string, gameId?: number) => {
    if (page === 'game-chat' || page === 'chat') {
      setChatGameId(page === 'game-chat' ? gameId ?? null : null);
      setCurrentPage('chat');
      return;
    }
    setCurrentPage(page as Page);
    if (gameId !== undefined) setSelectedGameId(gameId);
  };

  const goHome = () => {
    setCurrentPage('dashboard');
    setSelectedGameId(null);
    setGameOpenTab('');
  };

  const page = (() => { switch (currentPage) {
    case 'game-detail':
      return selectedGameId ? (
        <GameDetail key={`${selectedGameId}-${gameOpenTab}`} gameId={selectedGameId} onBack={goHome} openTab={gameOpenTab}
          onOpenGame={(id) => { setGameOpenTab(''); setSelectedGameId(id); }} />
      ) : (
        <Dashboard onNavigate={navigate} />
      );
    case 'create-game':
      return (
        <CreateGame
          onBack={goHome}
          onCreated={(gameId) => {
            setSelectedGameId(gameId);
            setCurrentPage('game-detail');
          }}
        />
      );
    case 'create-series':
      return <CreateSeries onBack={goHome} />;
    case 'my-payments':
      return <MyPayments onBack={goHome} onOpenGame={(id) => navigate('game-detail', id)} />;
    case 'admin-summary':
      return <AdminSummary onBack={goHome} />;
    case 'manage-users':
      return <ManageUsers onBack={goHome} />;
    case 'profile':
      return <ProfilePage onBack={goHome} />;
    case 'moderator-preferences':
      return <ModeratorPreferences onBack={goHome} />;
    case 'moderator-screens':
      return <ModeratorScreens onBack={goHome} />;
    case 'admin-screens':
      return <AdminScreens onBack={goHome} />;
    case 'search-grounds':
      return <SearchGrounds onBack={goHome} onViewGame={(gameId) => { setSelectedGameId(gameId); setCurrentPage('game-detail'); }} />;
    case 'backend-settlement':
      return <BackendSettlement onBack={goHome} />;
    case 'game-search':
      return <GameSearch onBack={goHome} onViewGame={(gameId) => { setSelectedGameId(gameId); setCurrentPage('game-detail'); }} />;
    case 'ground-management':
      return <GroundManagement onBack={goHome} />;
    case 'payment-receivers':
      return <PaymentReceivers onBack={goHome} />;
    case 'hall-of-fame':
      return <HallOfFame onBack={goHome} />;
    case 'notification-settings':
      return <NotificationSettings onBack={goHome} />;
    case 'games':
      return <Dashboard onNavigate={navigate} view="games" />;
    case 'notifications':
      return <Dashboard onNavigate={navigate} view="notifications" />;
    case 'me':
      return <MePage onNavigate={navigate} />;
    case 'manage':
      return <ManagePage onNavigate={navigate} />;
    case 'chat':
      return <ChatPage onBack={goHome} gameId={chatGameId} />;
    default:
      return <Dashboard onNavigate={navigate} />;
  } })();

  return <AppShell page={currentPage} onNavigate={navigate}>{page}</AppShell>;
}

function ThemedApp() {
  const { activeRole } = useAuth();
  return (
    <ThemeProvider activeRole={activeRole || 'user'}>
      <ImpersonationBanner />
      <AppContent />
      <GetAppBanner />
      <DialogHost />
    </ThemeProvider>
  );
}

captureInviteFromUrl();

function App() {
  // Public route: #delete-account (Play Store requirement)
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const onHashChange = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  if (hash === '#delete-account') {
    return <DeleteAccount />;
  }

  return (
    <AuthProvider>
      <ThemedApp />
    </AuthProvider>
  );
}

export default App
