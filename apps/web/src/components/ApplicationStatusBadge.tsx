import type { ApplicationStatus } from '@jobnavigator/shared';

const statuses: Record<ApplicationStatus, { label: string; tone: string }> = {
  saved: { label: 'Saved', tone: 'neutral' },
  queued: { label: 'Queued', tone: 'neutral' },
  preparing: { label: 'Preparing', tone: 'indigo' },
  ready_for_review: { label: 'Ready for review', tone: 'indigo' },
  submitting: { label: 'Submitting', tone: 'indigo' },
  action_required: { label: 'Action required', tone: 'amber' },
  unconfirmed: { label: 'Unconfirmed', tone: 'amber' },
  applied: { label: 'Applied', tone: 'indigo' },
  assessment: { label: 'Assessment', tone: 'indigo' },
  interview: { label: 'Interview', tone: 'teal' },
  offer: { label: 'Offer', tone: 'teal' },
  accepted: { label: 'Accepted', tone: 'teal' },
  rejected: { label: 'Rejected', tone: 'red' },
  withdrawn: { label: 'Withdrawn', tone: 'neutral' },
};

export function ApplicationStatusBadge({ status }: { status: ApplicationStatus }) {
  const { label, tone } = statuses[status];
  return <span className={`workspace-status workspace-status-${tone}`}>{label}</span>;
}
