import { useState } from 'react';
import type { CanonicalResume } from '../lib/api';
import { ResumeSkillGroups } from './ResumeSkillGroups';

interface ChangeItem {
  section: string;
  field: string;
  original?: string | null;
  proposed: string;
  reason?: string | null;
}

interface DiffViewerProps {
  changes: ChangeItem[];
  onAcceptChange: (index: number) => void;
  onRejectChange: (index: number) => void;
  acceptedIndices: Set<number>;
  rejectedIndices: Set<number>;
  disabled?: boolean;
  skillComparison?: { original: CanonicalResume['skills']; proposed: CanonicalResume['skills'] };
}

const buttonClass = 'rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium disabled:opacity-50 dark:border-slate-600';

export function DiffViewer({
  changes, onAcceptChange, onRejectChange, acceptedIndices, rejectedIndices, disabled, skillComparison,
}: DiffViewerProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const change = changes[selectedIndex];
  if (!change) return <p className="text-sm text-gray-500 dark:text-gray-400">No changes proposed.</p>;

  const accepted = acceptedIndices.has(selectedIndex);
  const rejected = rejectedIndices.has(selectedIndex);
  const pending = changes.length - acceptedIndices.size - rejectedIndices.size;
  const position = /\[(\d+)\]/.exec(change.field);
  const section = change.field === 'summary' ? 'Summary' : change.section;
  const heading = position
    ? `${section} ${Number(position[1]) + 1} · ${change.field.includes('highlights') ? 'Highlight' : 'Description'}`
    : section;
  const skills = change.field === 'skills' ? skillComparison : undefined;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p aria-live="polite" className="text-gray-600 dark:text-gray-300">
          {acceptedIndices.size} accepted · {rejectedIndices.size} rejected · {pending} pending
        </p>
        <div className="flex items-center gap-2">
          <button type="button" className={buttonClass} disabled={disabled || selectedIndex === 0}
            onClick={() => setSelectedIndex(selectedIndex - 1)}>Previous</button>
          <span>{selectedIndex + 1} / {changes.length}</span>
          <button type="button" className={buttonClass} disabled={disabled || selectedIndex === changes.length - 1}
            onClick={() => setSelectedIndex(selectedIndex + 1)}>Next</button>
        </div>
      </div>
      <article className="space-y-3 rounded-xl border border-gray-200 p-4 dark:border-gray-700">
        <div className="flex items-center justify-between gap-2">
          <h4 className="font-medium capitalize">{heading}</h4>
          <span className="text-sm text-gray-600 dark:text-gray-300">{accepted ? 'Accepted' : rejected ? 'Rejected' : 'Pending'}</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="min-w-0 rounded-lg bg-slate-50 p-3 dark:bg-slate-900">
            <h5 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Original</h5>
            {skills ? <ResumeSkillGroups skills={skills.original} /> : <p className="whitespace-pre-wrap break-words text-sm">{change.original || '—'}</p>}
          </div>
          <div className="min-w-0 rounded-lg bg-blue-50 p-3 dark:bg-blue-950/50">
            <h5 className="mb-1 text-xs font-semibold uppercase tracking-wide text-blue-700 dark:text-blue-300">Proposed</h5>
            {skills ? <ResumeSkillGroups skills={skills.proposed} baseline={skills.original} /> : <p className="whitespace-pre-wrap break-words text-sm">{change.proposed || '—'}</p>}
          </div>
        </div>
        {change.reason && <p className="text-sm text-gray-600 dark:text-gray-300">{change.reason}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={buttonClass + ' border-green-700 bg-green-700 text-white'}
            onClick={() => onAcceptChange(selectedIndex)} disabled={disabled || accepted}>Accept change</button>
          <button type="button" className={buttonClass}
            onClick={() => onRejectChange(selectedIndex)} disabled={disabled || rejected}>Reject change</button>
        </div>
      </article>
    </div>
  );
}
