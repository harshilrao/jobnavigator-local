import { useEffect, useRef } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { workspaceLinks, type User } from './Sidebar';
import { WorkspaceIcon } from './WorkspaceIcon';

const tabs = [
  { ...workspaceLinks.dashboard, label: 'Home' },
  workspaceLinks.jobs,
  workspaceLinks.applications,
  { ...workspaceLinks.documents, label: 'Documents' },
];
const moreLinks = [workspaceLinks.discover, workspaceLinks.tailored, workspaceLinks.settings];

export function MobileNavigation({ user, onLogout }: { user: User; onLogout: () => void }) {
  const menu = useRef<HTMLDialogElement>(null);
  const location = useLocation();

  useEffect(() => { menu.current?.close(); }, [location.key]);

  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 55rem)');
    const closeOnDesktop = () => { if (!narrow.matches) menu.current?.close(); };
    narrow.addEventListener('change', closeOnDesktop);
    return () => narrow.removeEventListener('change', closeOnDesktop);
  }, []);

  return (
    <>
      <nav className="workspace-mobile-nav" aria-label="Mobile navigation">
        {tabs.map(tab => (
          <NavLink key={tab.path} to={tab.path} end={tab.path === '/'} className="workspace-mobile-tab">
            <span className="workspace-mobile-tab-icon"><WorkspaceIcon name={tab.icon} /></span>
            {tab.label}
          </NavLink>
        ))}
        <button type="button" className="workspace-mobile-tab" aria-haspopup="dialog" aria-controls="workspace-more"
          data-current={moreLinks.some(link => link.path === location.pathname) || undefined}
          onClick={() => { if (!menu.current?.open) menu.current?.showModal(); }}>
          <span className="workspace-mobile-tab-icon"><WorkspaceIcon name="more" /></span>
          More
        </button>
      </nav>

      <dialog ref={menu} id="workspace-more" className="workspace-mobile-menu" aria-labelledby="workspace-more-title"
        onClick={event => { if (event.target === event.currentTarget) menu.current?.close(); }}>
        <div className="workspace-mobile-menu-content">
          <header className="workspace-mobile-menu-header">
            <h2 id="workspace-more-title">More</h2>
            <button type="button" aria-label="Close menu" className="workspace-icon-button" onClick={() => menu.current?.close()}>
              <WorkspaceIcon name="close" />
            </button>
          </header>
          <nav className="workspace-mobile-menu-links" aria-label="More destinations">
            {moreLinks.map(link => (
              <NavLink key={link.path} to={link.path} onClick={() => menu.current?.close()} className="workspace-mobile-menu-link">
                <span className="workspace-mobile-menu-icon"><WorkspaceIcon name={link.icon} /></span>
                <span>{link.label}</span>
                <WorkspaceIcon name="next" className="size-4" />
              </NavLink>
            ))}
          </nav>
          <footer className="workspace-mobile-menu-account">
            <span className="workspace-avatar" aria-hidden="true">{user.email.slice(0, 1).toUpperCase()}</span>
            <span className="truncate" title={user.email}>{user.email}</span>
            <button type="button" className="workspace-icon-button" onClick={onLogout} aria-label="Log out" title="Log out">
              <WorkspaceIcon name="logout" />
            </button>
          </footer>
        </div>
      </dialog>
    </>
  );
}
