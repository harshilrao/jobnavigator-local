import { useEffect, useRef, type ReactNode } from 'react';
import { DocumentPreview } from './TemplatePreview';
import type { getResumeReviewSections, ResumeReviewSection } from './resumeReviewSections';

export function ResumeReviewOverlay({ html, sections, current, finalized, showFullResume, disabled,
  onShowFullResume, onReopen, onFinalize, children }: {
  html: string;
  sections: ReturnType<typeof getResumeReviewSections>;
  current: ResumeReviewSection | null;
  finalized: ReadonlySet<ResumeReviewSection>;
  showFullResume: boolean;
  disabled: boolean;
  onShowFullResume: () => void;
  onReopen: (section: ResumeReviewSection) => void;
  onFinalize: () => void;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const restore = useRef<HTMLButtonElement>(null);
  const index = sections.findIndex(section => section.id === current);
  const active = sections[index];
  useEffect(() => {
    const target = showFullResume ? restore.current : heading.current;
    target?.focus({ preventScroll: window.matchMedia('(min-width: 640px)').matches });
  }, [current, showFullResume]);

  return (
    <section className="mx-auto max-w-4xl space-y-3" aria-label="Resume review">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-slate-600 dark:text-slate-300" aria-live="polite">
          {finalized.size} of {sections.length} sections finalized
        </p>
      </div>
      <ol className="flex flex-wrap gap-1.5" aria-label="Resume sections">
        {sections.map(({ id, label }) => {
          const done = finalized.has(id);
          return <li key={id} aria-current={current === id ? 'step' : undefined}
            className={`rounded-lg text-xs font-medium ${current === id ? 'bg-indigo-100 text-indigo-900 dark:bg-indigo-900 dark:text-indigo-100' : 'bg-slate-100 text-slate-700 dark:bg-slate-900 dark:text-slate-300'}`}>
            {done ? <button type="button" disabled={disabled} className="px-2.5 py-2 hover:underline"
              aria-label={`Reopen ${label}`} onClick={() => onReopen(id)}>
              <span aria-hidden="true">✓ </span>{label}
            </button> : <span className="inline-block px-2.5 py-2">{label}</span>}
          </li>;
        })}
      </ol>
      <div className="relative space-y-2 sm:h-[min(680px,70dvh)] sm:min-h-[440px] sm:space-y-0 sm:overflow-hidden sm:rounded-xl sm:bg-slate-100 dark:sm:bg-slate-950">
        <DocumentPreview html={html} title="Live resume preview" height={active && !showFullResume ? 'h-56 sm:h-full' : 'h-[65dvh] sm:h-full'} />
        {active && showFullResume && <button type="button" ref={restore} onClick={onShowFullResume}
          className="absolute bottom-3 right-3 rounded-lg bg-indigo-700 px-3 py-2 text-sm font-semibold text-white shadow-lg hover:bg-indigo-800">
          Return to section review
        </button>}
        {active && (
          <div hidden={showFullResume} className="sm:pointer-events-none sm:absolute sm:inset-x-0 sm:bottom-0 sm:bg-gradient-to-t sm:from-slate-900/45 sm:px-5 sm:pb-5 sm:pt-8">
            <section aria-labelledby="resume-section-title" className="pointer-events-auto mx-auto flex max-w-2xl flex-col rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900 sm:max-h-[min(57vh,26rem)] sm:shadow-xl">
              <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-slate-700">
                <div>
                  <h3 id="resume-section-title" ref={heading} tabIndex={-1} className="font-semibold">{active.label}</h3>
                  <p className="text-xs text-slate-600 dark:text-slate-300">Section {index + 1} of {sections.length}</p>
                </div>
                <button type="button" onClick={onShowFullResume}
                  className="workspace-touch-target rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium dark:border-slate-600">
                  Minimize editor
                </button>
              </header>
              <div key={active.id} className="min-h-0 space-y-3 p-3 sm:overflow-y-auto sm:overscroll-contain sm:p-4">{children}</div>
              <footer className="flex shrink-0 justify-end border-t border-slate-200 px-4 py-2.5 dark:border-slate-700">
                <button type="button" disabled={disabled} onClick={onFinalize}
                  className="workspace-touch-target w-full rounded-lg bg-indigo-700 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-800 disabled:opacity-50 sm:w-auto">
                  {finalized.size + 1 === sections.length ? 'Finalize section and review resume' : 'Finalize section and continue'}
                </button>
              </footer>
            </section>
          </div>
        )}
      </div>
      <p className="flex flex-wrap gap-3 text-xs text-slate-600 dark:text-slate-300">
        <span className="rounded bg-yellow-200 px-1 text-slate-900">Job keyword</span>
        <span className="font-semibold text-blue-700 dark:text-blue-300">Edited wording</span>
      </p>
    </section>
  );
}
