import { useEffect, useMemo, useState } from 'react';
import { renderDocumentTemplate } from '@jobnavigator/shared';
import { getOriginalDocumentFile, type CanonicalResume, type DocumentView } from '../lib/api';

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

type UploadedResume = Pick<DocumentView, 'id' | 'originalFilename'>;

function UploadedResumePreview({ id, originalFilename }: UploadedResume) {
  const [file, setFile] = useState<{ url: string; isPdf: boolean }>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    let url: string | undefined;
    getOriginalDocumentFile(id, 'preview').then(blob => {
      if (cancelled) return;
      url = URL.createObjectURL(blob);
      setFile({ url, isPdf: blob.type === 'application/pdf' });
    }).catch(error => {
      if (!cancelled) setError(error instanceof Error ? error.message : 'Could not load the uploaded resume.');
    });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id]);

  if (error) return <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>;
  if (!file) return <p role="status" className="text-sm text-gray-500">Loading uploaded resume…</p>;

  return (
    <div className="space-y-2">
      <a href={file.url} download={originalFilename} className="break-all text-sm text-blue-600 dark:text-blue-300">
        Download {originalFilename}
      </a>
      {file.isPdf && (
        <iframe src={file.url} title={originalFilename} referrerPolicy="no-referrer"
          className="block h-[680px] w-full rounded-lg border border-gray-200 bg-white dark:border-gray-700" />
      )}
    </div>
  );
}

interface TemplatePreviewSideBySideProps {
  originalResume: CanonicalResume;
  uploadedResume?: UploadedResume;
  tailoredResume: CanonicalResume;
  htmlTemplate: string;
  cssTemplate: string;
  originalLabel?: string;
  tailoredLabel?: string;
}

export function TemplatePreviewSideBySide({
  originalResume,
  uploadedResume,
  tailoredResume,
  htmlTemplate,
  cssTemplate,
  originalLabel = 'Original Resume',
  tailoredLabel = 'Tailored Resume',
}: TemplatePreviewSideBySideProps) {
  const previews = useMemo(() => [
    { label: originalLabel, html: uploadedResume ? '' : renderDocumentTemplate(htmlTemplate, cssTemplate, { ...originalResume }) },
    { label: tailoredLabel, html: renderDocumentTemplate(htmlTemplate, cssTemplate, { ...tailoredResume }) },
  ], [htmlTemplate, cssTemplate, originalResume, tailoredResume, originalLabel, tailoredLabel, uploadedResume]);

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      {previews.map(({ label, html }, index) => (
        <section key={index} className="min-w-0">
          <h4 className="mb-2 text-sm font-medium text-gray-700 dark:text-gray-200">{label}</h4>
          {index === 0 && uploadedResume
            ? <UploadedResumePreview key={uploadedResume.id} {...uploadedResume} />
            : <DocumentPreview title={label} html={html} />}
        </section>
      ))}
    </div>
  );
}
