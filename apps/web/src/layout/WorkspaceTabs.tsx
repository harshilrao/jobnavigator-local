import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createRoutesFromChildren, matchRoutes, Routes, useLocation, type Location } from 'react-router-dom';

const TabActive = createContext(true);
export const useTabActive = () => useContext(TabActive);

// Refresh missing input options after visiting Documents without remounting the form.
export function useTabReturn(onReturn: () => void) {
  const active = useTabActive();
  const previous = useRef(active);
  useEffect(() => {
    if (active && !previous.current) onReturn();
    previous.current = active;
  }, [active, onReturn]);
}

function tabKey({ pathname, search }: Location) {
  const path = pathname.replace(/\/+$/, '') || '/';
  // The job list and its detail dialog share filters and selection.
  if (/^\/jobs\/[^/]+$/.test(path)) return '/jobs';
  if (/^\/jobs\/[^/]+\/(tailor|cover-letter)$/.test(path)) {
    const query = new URLSearchParams(search);
    return JSON.stringify([path, query.get('resume'), query.get('match')]);
  }
  return path;
}

// Keep each visited page on its own router location. Hidden editors must never
// see another page's job ID or query string while their requests are pending.
export function WorkspaceTabs({ children }: { children: ReactNode }) {
  const requested = useLocation();
  const [visited, setVisited] = useState(() => new Map<string, Location>());
  // Application links omit the resume ID. Reopen the last editor for that
  // job, while explicit resume links always select their own draft.
  const location = !requested.search && /\/(tailor|cover-letter)$/.test(requested.pathname)
    ? [...visited.values()].reverse().find(item => item.pathname === requested.pathname) ?? requested
    : requested;
  const current = tabKey(location);
  const path = matchRoutes(createRoutesFromChildren(children), location)?.at(-1)?.route.path;
  const redirect = path === '*' || path === '/login' || path === '/searches';
  const pages = new Map(visited);
  pages.set(current, location);
  useLayoutEffect(() => {
    if (redirect) return;
    setVisited(previous => {
      const updated = new Map(previous);
      updated.delete(current);
      updated.set(current, location);
      return updated;
    });
  }, [current, location, redirect]);

  return [...pages].map(([key, page]) => (
    <TabActive.Provider key={key} value={key === current}>
      <div hidden={key !== current}>
        <Routes location={page}>{children}</Routes>
      </div>
    </TabActive.Provider>
  ));
}
