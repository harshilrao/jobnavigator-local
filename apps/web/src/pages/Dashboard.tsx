import { UsageDashboard } from '@/components/UsageDashboard';
import { useTabActive } from '@/layout/WorkspaceTabs';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ApplicationView } from '@jobnavigator/shared';
import { ApplicationStatusBadge } from '@/components/ApplicationStatusBadge';
import { WorkspaceIcon, type WorkspaceIconName } from '@/layout/WorkspaceIcon';
import { getJobs, listApplications } from '@/lib/api';

interface DashboardData {
  jobs?: number;
  applications?: ApplicationView[];
  loadError: boolean;
}

const displayNumber = new Intl.NumberFormat();
const displayDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const closedStages = new Set<ApplicationView['status']>(['accepted', 'rejected', 'withdrawn']);

const workflow: { icon: WorkspaceIconName; title: string; path: string; description: string }[] = [
  { icon: 'search', title: 'Discover jobs', path: '/scrape', description: 'Search across boards and find roles worth reviewing.' },
  { icon: 'documents', title: 'Add your base resume', path: '/documents', description: 'Upload the resume you want to tailor for each role.' },
  { icon: 'jobs', title: 'Review a posting', path: '/jobs', description: 'Choose a role and tailor your resume to its requirements.' },
];

export function Dashboard() {
  const visible = useTabActive();
  const [data, setData] = useState<DashboardData | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    void Promise.allSettled([
      getJobs({ page: 1, limit: 1, sort: 'createdAt', order: 'desc' }),
      listApplications(),
    ]).then(([jobs, applications]) => {
      if (!active) return;
      setData({
        jobs: jobs.status === 'fulfilled' ? jobs.value.total : undefined,
        applications: applications.status === 'fulfilled' ? applications.value : undefined,
        loadError: jobs.status === 'rejected' || applications.status === 'rejected',
      });
    });
    return () => { active = false; };
  }, [reload, visible]);

  const applications = data?.applications;
  const latest = applications
    ? [...applications].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5)
    : [];
  const metrics: { label: string; value?: number; link: string; icon: WorkspaceIconName; color: string }[] = [
    { label: 'Jobs in workspace', value: data?.jobs, link: '/jobs', icon: 'jobs', color: 'indigo' },
    { label: 'Active applications', value: applications?.filter(item => !closedStages.has(item.status)).length, link: '/applications', icon: 'applications', color: 'teal' },
    { label: 'In interview stage', value: applications?.filter(item => item.status === 'interview').length, link: '/applications', icon: 'interview', color: 'blue' },
    { label: 'Needs attention', value: applications?.filter(item => item.status === 'action_required' || item.status === 'unconfirmed').length, link: '/applications', icon: 'attention', color: 'amber' },
  ];

  return (
    <div className="workspace-dashboard">
      <section className="workspace-hero">
        <div className="workspace-hero-content">
          <h1>Your job search</h1>
          <p>Discover roles, tailor your documents, and keep track of your applications.</p>
          <div className="workspace-hero-actions">
            <Link className="workspace-primary-button" to="/scrape">
              <WorkspaceIcon name="search" />
              Discover jobs
            </Link>
            <Link className="workspace-secondary-button" to="/applications">
              View applications
              <WorkspaceIcon name="arrow" />
            </Link>
          </div>
        </div>
        <div className="workspace-hero-art" aria-hidden="true">
          <div className="workspace-hero-art-tile"><WorkspaceIcon name="search" /></div>
          <div className="workspace-hero-art-tile"><WorkspaceIcon name="documents" /></div>
          <div className="workspace-hero-art-tile"><WorkspaceIcon name="applications" /></div>
        </div>
      </section>

      {data?.loadError && (
        <div role="status" className="workspace-dashboard-alert">
          <span>Some workspace data could not load.</span>
          <button type="button" onClick={() => { setData(null); setReload(value => value + 1); }}>Retry</button>
        </div>
      )}

      <section className="workspace-metrics" aria-label="Job search totals" aria-busy={!data}>
        {metrics.map(metric => (
          <Link key={metric.label} className="workspace-metric layer-panel" to={metric.link}>
            <div>
              <div className="workspace-metric-label">{metric.label}</div>
              <div className="workspace-metric-value">{metric.value === undefined ? '—' : displayNumber.format(metric.value)}</div>
            </div>
            <span className={`workspace-metric-icon workspace-metric-${metric.color}`}>
              <WorkspaceIcon name={metric.icon} />
            </span>
          </Link>
        ))}
      </section>

      <UsageDashboard />
      <div className="workspace-dashboard-columns">
        <section className="layer-panel workspace-dashboard-panel" aria-labelledby="dashboard-latest">
          <div className="workspace-dashboard-panel-header">
            <h2 id="dashboard-latest">Recent applications</h2>
            <Link to="/applications">View all <WorkspaceIcon name="arrow" /></Link>
          </div>
          {latest.length ? (
            <ul className="workspace-activity">
              {latest.map(item => (
                <li key={item.jobId}>
                  <Link to={`/applications/${item.jobId}`}>
                    <span className="workspace-activity-role">
                      <strong>{item.title}</strong>
                      <span>
                        {item.company ? `${item.company} · ` : ''}
                        <time dateTime={item.updatedAt}>{displayDate.format(new Date(item.updatedAt))}</time>
                      </span>
                    </span>
                    <ApplicationStatusBadge status={item.status} />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="workspace-activity-empty">
              <span className="workspace-metric-icon workspace-metric-indigo"><WorkspaceIcon name="applications" /></span>
              <p>{!data ? 'Loading applications…' : applications ? 'No applications yet' : 'Applications are unavailable'}</p>
              {applications && <Link to="/jobs">Browse your jobs <WorkspaceIcon name="arrow" /></Link>}
            </div>
          )}
        </section>

        <section className="layer-panel workspace-dashboard-panel" aria-labelledby="dashboard-next">
          <div className="workspace-dashboard-panel-header">
            <h2 id="dashboard-next">Prepare an application</h2>
          </div>
          <ul className="workspace-workflow">
            {workflow.map(step => (
              <li key={step.path}>
                <Link to={step.path}>
                  <span className="workspace-workflow-icon"><WorkspaceIcon name={step.icon} /></span>
                  <span>
                    <strong>{step.title}</strong>
                    <span>{step.description}</span>
                  </span>
                  <WorkspaceIcon name="next" className="size-4" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
