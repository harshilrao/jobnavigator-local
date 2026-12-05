import { Link, useLocation } from 'react-router-dom';
import { BrandLink } from './Sidebar';
import { WorkspaceIcon, type WorkspaceIconName } from './WorkspaceIcon';

export type Theme = 'light' | 'dark' | 'system';

const themeIcon: Record<Theme, WorkspaceIconName> = { light: 'day', dark: 'night', system: 'system' };

const routeLabels: Record<string, string> = {
  jobs: 'Jobs',
  scrape: 'Discover jobs',
  applications: 'Applications',
  documents: 'My documents',
  'generated-documents': 'Tailored documents',
  settings: 'Settings',
};

const jobRouteLabels: Record<string, string> = {
  tailor: 'Tailor resume',
  'cover-letter': 'Cover letter',
  'generated-documents': 'Tailored documents',
};

export function TopBar({
  theme,
  onThemeToggle,
  signedIn,
  mobileOpen,
  onMenuToggle,
}: {
  theme: Theme;
  onThemeToggle: () => void;
  signedIn: boolean;
  mobileOpen: boolean;
  onMenuToggle: () => void;
}) {
  const [, section, , jobRoute] = useLocation().pathname.split('/');
  const label = routeLabels[section] ?? 'Dashboard';
  const jobLabel = section === 'jobs' ? jobRouteLabels[jobRoute] : undefined;

  return (
    <header className="workspace-topbar">
      <div className="workspace-topbar-context">
        {signedIn && (
          <button
            type="button"
            className="workspace-icon-button workspace-menu-button"
            onClick={onMenuToggle}
            aria-controls="workspace-navigation"
            aria-expanded={mobileOpen}
            aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
          >
            <WorkspaceIcon name={mobileOpen ? 'close' : 'menu'} />
          </button>
        )}
        <BrandLink className={signedIn ? 'workspace-mobile-brand' : ''} />
        {signedIn && (
          <div className="workspace-route">
            {jobLabel ? (
              <>
                <Link to="/jobs">Jobs</Link>
                <WorkspaceIcon name="next" className="size-4" />
                <span>{jobLabel}</span>
              </>
            ) : <span>{label}</span>}
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={onThemeToggle}
        className="workspace-icon-button"
        title={`Appearance: ${theme}`}
        aria-label={`Change appearance. Current setting: ${theme}`}
      >
        <WorkspaceIcon name={themeIcon[theme]} />
      </button>
    </header>
  );
}
