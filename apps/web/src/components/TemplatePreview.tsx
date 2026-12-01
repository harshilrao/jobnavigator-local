import { useMemo } from 'react';
import { renderDocumentTemplate } from '@jobnavigator/shared';
import type { CanonicalResume } from '../lib/api';

export function DocumentPreview({ html, title }: { html: string; title: string }) {
  return (
    <iframe
      srcDoc={html}
      title={title}
      sandbox=""
      referrerPolicy="no-referrer"
      className="block h-[680px] w-full rounded-lg border border-gray-200 bg-white dark:border-gray-700"
    />
  );
}

interface TemplatePreviewSideBySideProps {
  originalResume: CanonicalResume;
  tailoredResume: CanonicalResume;
  htmlTemplate: string;
  cssTemplate: string;
  originalLabel?: string;
  tailoredLabel?: string;
}

export function TemplatePreviewSideBySide({
  originalResume,
  tailoredResume,
  htmlTemplate,
  cssTemplate,
  originalLabel = 'Original Resume',
  tailoredLabel = 'Tailored Resume',
}: TemplatePreviewSideBySideProps) {
  const previews = useMemo(() => [
    { label: originalLabel, html: renderDocumentTemplate(htmlTemplate, cssTemplate, { ...originalResume }) },
    { label: tailoredLabel, html: renderDocumentTemplate(htmlTemplate, cssTemplate, { ...tailoredResume }) },
  ], [htmlTemplate, cssTemplate, originalResume, tailoredResume, originalLabel, tailoredLabel]);

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      {previews.map(({ label, html }) => (
        <section key={label} className="min-w-0">
          <h4 className="mb-2 text-sm font-medium text-gray-700 dark:text-gray-200">{label}</h4>
          <DocumentPreview title={label} html={html} />
        </section>
      ))}
    </div>
  );
}
