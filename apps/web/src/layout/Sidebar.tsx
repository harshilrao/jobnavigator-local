import { Link, NavLink } from 'react-router-dom';
import { WorkspaceIcon, type WorkspaceIconName } from './WorkspaceIcon';

export interface User {
  id: string;
  email: string;
}

const navigation: { label: string; links: { label: string; path: string; icon: WorkspaceIconName }[] }[] = [
  {
    label: 'Workspace',
    links: [
      { label: 'Dashboard', path: '/', icon: 'dashboard' },
      { label: 'Discover jobs', path: '/scrape', icon: 'search' },
      { label: 'Jobs', path: '/jobs', icon: 'jobs' },
      { label: 'Applications', path: '/applications', icon: 'applications' },
    ],
  },
  {
    label: 'Documents',
    links: [
      { label: 'My documents', path: '/documents', icon: 'documents' },
      { label: 'Tailored documents', path: '/generated-documents', icon: 'generated' },
    ],
  },
];

export function BrandLink({ className, onClick }: { className?: string; onClick?: () => void }) {
  return (
    <Link to="/" className={`workspace-brand ${className ?? ''}`} onClick={onClick}>
      <span className="workspace-brand-mark"><WorkspaceIcon name="logo" /></span>
      <span>JobNavigator Local</span>
    </Link>
  );
}

export function Sidebar({
  user,
  mobileOpen,
  onNavigate,
  onLogout,
}: {
  user: User;
  mobileOpen: boolean;
  onNavigate: () => void;
  onLogout: () => void;
}) {
  const initials = user.email.slice(0, 1).toUpperCase();

  return (
    <aside id="workspace-navigation" className={`workspace-sidebar ${mobileOpen ? 'workspace-sidebar-open' : ''}`}>
      <BrandLink className="workspace-sidebar-brand" onClick={onNavigate} />
      <nav aria-label="Main navigation" className="workspace-nav">
        {navigation.map(group => (
          <div key={group.label}>
            <h2>{group.label}</h2>
            <ul>
              {group.links.map(link => (
                <li key={link.path}>
                  <NavLink to={link.path} end={link.path === '/'} onClick={onNavigate} className="workspace-nav-link">
                    <WorkspaceIcon name={link.icon} />
                    {link.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
        <NavLink to="/settings" onClick={onNavigate} className="workspace-nav-link">
          <WorkspaceIcon name="settings" />
          Settings
        </NavLink>
      </nav>

      <div className="workspace-sidebar-account">
        <span className="workspace-avatar" aria-hidden="true">{initials}</span>
        <span className="truncate" title={user.email}>{user.email}</span>
        <button type="button" onClick={onLogout} aria-label="Log out" title="Log out">
          <WorkspaceIcon name="logout" />
        </button>
      </div>
    </aside>
  );
}
