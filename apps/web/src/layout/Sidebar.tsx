import { Link, NavLink } from 'react-router-dom';
import { WorkspaceIcon, type WorkspaceIconName } from './WorkspaceIcon';

export interface User {
  id: string;
  email: string;
}

export const workspaceLinks = {
  dashboard: { label: 'Dashboard', path: '/', icon: 'dashboard' },
  discover: { label: 'Discover jobs', path: '/scrape', icon: 'search' },
  jobs: { label: 'Jobs', path: '/jobs', icon: 'jobs' },
  applications: { label: 'Applications', path: '/applications', icon: 'applications' },
  documents: { label: 'My documents', path: '/documents', icon: 'documents' },
  tailored: { label: 'Tailored documents', path: '/generated-documents', icon: 'generated' },
  settings: { label: 'Settings', path: '/settings', icon: 'settings' },
} satisfies Record<string, { label: string; path: string; icon: WorkspaceIconName }>;

const navigation = [
  {
    label: 'Workspace',
    links: [workspaceLinks.dashboard, workspaceLinks.discover, workspaceLinks.jobs, workspaceLinks.applications],
  },
  {
    label: 'Documents',
    links: [workspaceLinks.documents, workspaceLinks.tailored],
  },
];

export function BrandLink({ className }: { className?: string }) {
  return (
    <Link to="/" className={`workspace-brand ${className ?? ''}`}>
      <span className="workspace-brand-mark"><WorkspaceIcon name="logo" /></span>
      <span>JobNavigator Local</span>
    </Link>
  );
}

export function Sidebar({ user, onLogout }: { user: User; onLogout: () => void }) {
  const initials = user.email.slice(0, 1).toUpperCase();

  return (
    <aside className="workspace-sidebar">
      <BrandLink className="workspace-sidebar-brand" />
      <nav aria-label="Main navigation" className="workspace-nav">
        {navigation.map(group => (
          <div key={group.label}>
            <h2>{group.label}</h2>
            <ul>
              {group.links.map(link => (
                <li key={link.path}>
                  <NavLink to={link.path} end={link.path === '/'} className="workspace-nav-link">
                    <WorkspaceIcon name={link.icon} />
                    {link.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
        <NavLink to={workspaceLinks.settings.path} className="workspace-nav-link">
          <WorkspaceIcon name={workspaceLinks.settings.icon} />
          {workspaceLinks.settings.label}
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
