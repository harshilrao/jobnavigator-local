import { useState } from 'react';
import type { ResumeRevisionView } from '../lib/api';

interface RevisionHistoryProps {
  revisions: ResumeRevisionView[];
  onSelectRevision: (revision: ResumeRevisionView) => void;
  currentRevisionId: string;
}

export function RevisionHistory({
  revisions,
  onSelectRevision,
  currentRevisionId,
}: RevisionHistoryProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const formatDate = (iso: string): string => {
    return new Date(iso).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  if (revisions.length === 0) {
    return (
      <div className="text-center py-8 text-gray-500 dark:text-gray-400">
        <p>No revision history available</p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {revisions.map((revision, index) => {
        const isCurrent = revision.id === currentRevisionId;
        const isExpanded = expandedId === revision.id;

        return (
          <div
            key={revision.id}
            className={`rounded-lg border transition-colors ${
              isCurrent
                ? 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800'
                : 'bg-white dark:bg-gray-800 border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600'
            }`}
          >
            <button
              type="button"
              onClick={() => setExpandedId(isExpanded ? null : revision.id)}
              className="w-full px-4 py-3 flex items-center justify-between text-left"
            >
              <div className="flex items-center gap-3">
                <div className={`w-2 h-2 rounded-full ${isCurrent ? 'bg-blue-500' : 'bg-gray-400'}`} />
                <div>
                  <div className="font-medium text-gray-900 dark:text-white">
                    {revision.name}
                  </div>
                  <div className="text-sm text-gray-500 dark:text-gray-400 flex items-center gap-2">
                    <span>{formatDate(revision.createdAt)}</span>
                    <span className="px-2 py-0.5 text-xs bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300 rounded">
                      {revision.template}
                    </span>
                    {revision.jobTitle && (
                      <span className="px-2 py-0.5 text-xs bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200 rounded">
                        {revision.jobTitle}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-3">
                {revision.changesCount !== undefined && (
                  <span className="text-xs text-gray-500 dark:text-gray-400">
                    {revision.changesCount} suggested changes
                  </span>
                )}
                {isCurrent && (
                  <span className="px-2 py-0.5 text-xs font-medium bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200 rounded-full">
                    Current
                  </span>
                )}
                <svg
                  className={`w-5 h-5 text-gray-400 transition-transform ${isExpanded ? 'rotate-90' : ''}`}
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                </svg>
              </div>
            </button>

            {isExpanded && (
              <div className="px-4 pb-4 border-t border-gray-200 dark:border-gray-700">
                <button
                  type="button"
                  onClick={() => onSelectRevision(revision)}
                  disabled={isCurrent}
                  className="w-full px-3 py-2 text-sm font-medium text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                  </svg>
                  {isCurrent ? 'Current Version' : 'View This Revision'}
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}