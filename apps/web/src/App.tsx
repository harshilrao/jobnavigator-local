import { useState, useEffect, useLayoutEffect, useCallback, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { WorkspaceTabs } from '@/layout/WorkspaceTabs';
import { Sidebar } from '@/layout/Sidebar';
import { MobileNavigation } from '@/layout/MobileNavigation';
import { TopBar, type Theme } from '@/layout/TopBar';
import { Dashboard } from '@/pages/Dashboard';
import { Jobs } from '@/pages/Jobs';
import { Documents } from '@/pages/Documents';
import { Settings } from '@/pages/Settings';
import { Login } from '@/pages/Login';
import { Scrape } from '@/pages/Scrape';
import { ResumeTailorPage } from '@/pages/ResumeTailor';
import { CoverLetterPage } from '@/pages/CoverLetter';
import { Applications } from '@/pages/Applications';
import { ApplicationAutopilot } from '@/pages/ApplicationAutopilot';
import { GeneratedDocuments } from '@/pages/GeneratedDocuments';
import {
  getCurrentUser,
  logout,
  subscribeToSession,
} from '@/lib/api';

function storedTheme(): Theme {
  if (typeof localStorage === 'undefined') return 'system';
  const value = localStorage.getItem('jn_theme');
  return value === 'light' || value === 'dark' ? value : 'system';
}

function RequireSignIn() {
  const { pathname, search, hash } = useLocation();
  return <Navigate to="/login" replace state={{ returnTo: pathname + search + hash }} />;
}

function SignInRoute({ signedIn }: { signedIn: boolean }) {
  const { state } = useLocation();
  const returnTo = state?.returnTo;
  const destination = typeof returnTo === 'string' && returnTo.startsWith('/') && !returnTo.startsWith('//') && !returnTo.includes('\\')
    ? returnTo
    : '/';
  return signedIn ? <Navigate to={destination} replace /> : <Login />;
}

function WorkspaceMain({ children }: { children: ReactNode }) {
  const main = useRef<HTMLElement>(null);
  const positions = useRef(new Map<string, number>());
  const { pathname, search } = useLocation();
  const page = pathname + search;

  useLayoutEffect(() => {
    const element = main.current;
    if (!element) return;
    element.scrollTop = positions.current.get(page) ?? 0;
    const remember = () => positions.current.set(page, element.scrollTop);
    element.addEventListener('scroll', remember);
    return () => element.removeEventListener('scroll', remember);
  }, [page]);

  return <main ref={main} id="workspace-main" className="workspace-main" tabIndex={-1}>{children}</main>;
}

export function App() {
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const user = useSyncExternalStore(subscribeToSession, getCurrentUser);

  useEffect(() => {
    const preference = window.matchMedia?.('(prefers-color-scheme: dark)');
    const update = () => document.documentElement.classList.toggle('dark', theme === 'dark' || (theme === 'system' && !!preference?.matches));
    localStorage.setItem('jn_theme', theme);
    update();
    if (theme !== 'system') return;
    preference?.addEventListener('change', update);
    return () => preference?.removeEventListener('change', update);
  }, [theme]);

  const cycleTheme = useCallback(() => {
    setTheme((t) => (t === 'light' ? 'dark' : t === 'dark' ? 'system' : 'light'));
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await logout();
    } catch {
      /* The API client clears local credentials even when the server is unavailable. */
    }
  }, []);

  return (
    <BrowserRouter>
      <div className={`workspace-shell ${user ? '' : 'workspace-signed-out'}`}>
        <a className="workspace-skip-link" href="#workspace-main">Skip to content</a>
        <TopBar
          theme={theme}
          onThemeToggle={cycleTheme}
          signedIn={!!user}
        />
        {user && <Sidebar user={user} onLogout={handleLogout} />}
        <WorkspaceMain key={user?.id ?? 'signed-out'}>
          <div className="workspace-content">
            {user ? (
              <WorkspaceTabs>
                <Route path="/" element={<Dashboard />} />
                <Route path="/jobs" element={<Jobs />} />
                <Route path="/jobs/:jobId" element={<Jobs />} />
                <Route path="/applications" element={<Applications />} />
                <Route path="/applications/runs/:runId" element={<ApplicationAutopilot />} />
                <Route path="/applications/:jobId" element={<Applications />} />
                <Route path="/jobs/:jobId/tailor" element={<ResumeTailorPage />} />
                <Route path="/jobs/:jobId/cover-letter" element={<CoverLetterPage />} />
                <Route path="/documents" element={<Documents />} />
                <Route path="/settings" element={<Settings theme={theme} setTheme={setTheme} user={user} />} />
                <Route path="/scrape" element={<Scrape />} />
                <Route path="/generated-documents" element={<GeneratedDocuments />} />
                <Route path="/jobs/:jobId/generated-documents" element={<GeneratedDocuments />} />
                <Route path="/login" element={<SignInRoute signedIn />} />
                <Route path="/searches" element={<Navigate to="/scrape" replace />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </WorkspaceTabs>
            ) : (
              <Routes>
                <Route path="/login" element={<SignInRoute signedIn={false} />} />
                <Route path="/searches" element={<Navigate to="/scrape" replace />} />
                <Route path="*" element={<RequireSignIn />} />
              </Routes>
            )}
          </div>
        </WorkspaceMain>
        {user && <MobileNavigation user={user} onLogout={handleLogout} />}
      </div>
    </BrowserRouter>
  );
}

export default App;
