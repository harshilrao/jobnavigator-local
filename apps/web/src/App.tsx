import { useState, useEffect, useCallback } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Sidebar } from '@/layout/Sidebar';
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
import { GeneratedDocuments } from '@/pages/GeneratedDocuments';
import {
  getCurrentUser,
  logout,
} from '@/lib/api';

function storedTheme(): Theme {
  if (typeof localStorage === 'undefined') return 'system';
  const value = localStorage.getItem('jn_theme');
  return value === 'light' || value === 'dark' ? value : 'system';
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const user = getCurrentUser();
  return user ? <>{children}</> : <Navigate to="/login" replace />;
}

export function App() {
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const [user, setUser] = useState(() => getCurrentUser());
  const [mobileOpen, setMobileOpen] = useState(false);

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

  const handleLogin = useCallback(() => {
    setUser(getCurrentUser());
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await logout();
    } catch {
      /* The API client clears local credentials even when the server is unavailable. */
    } finally {
      setUser(null);
      setMobileOpen(false);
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
          mobileOpen={mobileOpen}
          onMenuToggle={() => setMobileOpen(open => !open)}
        />
        {user && (
          <Sidebar
            user={user}
            mobileOpen={mobileOpen}
            onNavigate={() => setMobileOpen(false)}
            onLogout={handleLogout}
          />
        )}
        <main id="workspace-main" className="workspace-main" tabIndex={-1}>
          <div className="workspace-content">
            <Routes>
              <Route path="/login" element={user ? <Navigate to="/" replace /> : <Login onLogin={handleLogin} />} />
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
                path="/documents"
                element={
                  <ProtectedRoute>
                    <Documents />
                  </ProtectedRoute>
                }
              />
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
        </main>
      </div>
    </BrowserRouter>
  );
}

export default App;
