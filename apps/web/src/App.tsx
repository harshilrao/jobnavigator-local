import { useState, useEffect, useCallback, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { Sidebar } from '@/layout/Sidebar';
import { MobileNavigation } from '@/layout/MobileNavigation';
import { TopBar, type Theme } from '@/layout/TopBar';
import { Dashboard } from '@/pages/Dashboard';
import { Jobs } from '@/pages/Jobs';
import { Profile } from '@/pages/Profile';
import { Settings } from '@/pages/Settings';
import { Login } from '@/pages/Login';
import { Scrape } from '@/pages/Scrape';
import { ResumeTailorPage } from '@/pages/ResumeTailor';
import { CoverLetterPage } from '@/pages/CoverLetter';
import { Applications } from '@/pages/Applications';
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

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const user = getCurrentUser();
  const { pathname, search, hash } = useLocation();
  return user
    ? <>{children}</>
    : <Navigate to="/login" replace state={{ returnTo: pathname + search + hash }} />;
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
  const { pathname } = useLocation();

  useEffect(() => { if (main.current) main.current.scrollTop = 0; }, [pathname]);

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
        <WorkspaceMain>
          <div className="workspace-content">
            <Routes>
              <Route path="/login" element={<SignInRoute signedIn={!!user} />} />
              <Route
                path="/"
                element={
                  <ProtectedRoute>
                    <Dashboard />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/jobs"
                element={
                  <ProtectedRoute>
                    <Jobs />
                  </ProtectedRoute>
                }
              />
              <Route path="/jobs/:jobId" element={<ProtectedRoute><Jobs /></ProtectedRoute>} />
              <Route path="/applications" element={<ProtectedRoute><Applications /></ProtectedRoute>} />
              <Route path="/applications/:jobId" element={<ProtectedRoute><Applications /></ProtectedRoute>} />
              <Route
                path="/jobs/:jobId/tailor"
                element={
                  <ProtectedRoute>
                    <ResumeTailorPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/jobs/:jobId/cover-letter"
                element={
                  <ProtectedRoute>
                    <CoverLetterPage />
                  </ProtectedRoute>
                }
              />
              <Route path="/searches" element={<Navigate to="/scrape" replace />} />
              <Route
                path="/profile"
                element={
                  <ProtectedRoute>
                    <Profile />
                  </ProtectedRoute>
                }
              />
              <Route path="/documents" element={<Navigate to="/profile" replace />} />
              <Route
                path="/settings"
                element={
                  <ProtectedRoute>
                    <Settings theme={theme} setTheme={setTheme} user={user} />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/scrape"
                element={
                  <ProtectedRoute>
                    <Scrape />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/generated-documents"
                element={
                  <ProtectedRoute>
                    <GeneratedDocuments />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/jobs/:jobId/generated-documents"
                element={
                  <ProtectedRoute>
                    <GeneratedDocuments />
                  </ProtectedRoute>
                }
              />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </div>
        </WorkspaceMain>
        {user && <MobileNavigation user={user} onLogout={handleLogout} />}
      </div>
    </BrowserRouter>
  );
}

export default App;
