import { useState, useEffect, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  listGeneratedDocuments,
  getGeneratedDocument,
  approveGeneratedDocument,
  exportGeneratedDocument,
  deleteGeneratedDocument,
  type GeneratedDocumentView,
  type GeneratedDocumentType,
  type GeneratedDocumentStatus,
  type ResumeRevisionView,
} from '@/lib/api';

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getStatusBadge(status: GeneratedDocumentStatus) {
  const styles: Record<GeneratedDocumentStatus, string> = {
    draft: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400',
    approved: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
    exported: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400',
  };
  return (
    <span className={`px-2 py-0.5 rounded text-[10px] font-medium ${styles[status]}`}>
      {status.charAt(0).toUpperCase() + status.slice(1)}
    </span>
  );
}

function getTypeBadge(type: GeneratedDocumentType) {
  const styles: Record<GeneratedDocumentType, string> = {
    resume: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400',
    'cover-letter': 'bg-pink-100 text-pink-700 dark:bg-pink-900/30 dark:text-pink-400',
  };
  const labels: Record<GeneratedDocumentType, string> = {
    resume: 'Tailored Résumé',
    'cover-letter': 'Cover Letter',
  };
  return (
    <span className={`px-2 py-0.5 rounded text-[10px] font-medium ${styles[type]}`}>
      {labels[type]}
    </span>
  );
}

export function GeneratedDocuments() {
  const navigate = useNavigate();
  const { jobId } = useParams<{ jobId?: string }>();
  const [docs, setDocs] = useState<GeneratedDocumentView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [expandingId, setExpandingId] = useState<string | null>(null);
  const [expandedContent, setExpandedContent] = useState<GeneratedDocumentView | null>(null);
  // Preview modal state
  const [previewDoc, setPreviewDoc] = useState<GeneratedDocumentView | null>(null);
  const [previewTemplate, setPreviewTemplate] = useState<{ html: string; css: string } | null>(null);
  const [previewRevisions, setPreviewRevisions] = useState<ResumeRevisionView[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listGeneratedDocuments(jobId);
      setDocs(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load generated documents');
    } finally {
      setLoading(false);
    }
  }, [jobId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleApprove = async (id: string) => {
    setError(null);
    setMessage(null);
    try {
      const approved = await approveGeneratedDocument(id);
      setDocs(prev => prev.map(d => d.id === id ? approved : d));
      setMessage('Document approved successfully');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to approve document');
    }
  };

  const handleExport = async (id: string, format: 'pdf' | 'docx' | 'html') => {
    setError(null);
    setMessage(null);
    try {
      const { blob, fileName } = await exportGeneratedDocument(id, {
        format,
        margins: { top: 20, right: 20, bottom: 20, left: 20 },
        pageSize: 'A4',
      });

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      setMessage(`Exported as ${format.toUpperCase()}`);
      await load(); // Refresh to update status
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export document');
    }
  };

  const handleDelete = async (id: string, name: string) => {
    if (!window.confirm(`Delete "${name}"? This cannot be undone.`)) return;
    setError(null);
    setMessage(null);
    try {
      await deleteGeneratedDocument(id);
      setDocs(prev => prev.filter(d => d.id !== id));
      setMessage(`Deleted "${name}"`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const handleExpand = async (id: string) => {
    if (expandingId === id) {
      setExpandingId(null);
      setExpandedContent(null);
      return;
    }
    setExpandingId(id);
    setExpandedContent(null);
    try {
      const doc = await getGeneratedDocument(id);
      setExpandedContent(doc);
    } catch (err) {
      console.error('Failed to load document details:', err);
      setExpandingId(null);
    }
  };

  const handlePreview = async (doc: GeneratedDocumentView) => {
    console.log('[GeneratedDocuments] handlePreview called', { docId: doc.id, type: doc.type, status: doc.status, templateId: doc.templateId, originalResumeId: doc.originalResumeId });
    if (doc.type !== 'resume') {
      console.log('[GeneratedDocuments] Not a resume, returning');
      return;
    }
    setPreviewLoading(true);
    setPreviewDoc(doc);
    try {
      // Fetch template
      console.log('[GeneratedDocuments] Fetching template:', doc.templateId);
      const templateRes = await fetch(`/api/resumes/templates/resume/${doc.templateId}`, {
        headers: { Authorization: `Bearer ${localStorage.getItem('auth_token')}` },
      });
      console.log('[GeneratedDocuments] Template response:', templateRes.status, templateRes.ok);
      if (templateRes.ok) {
        const template = await templateRes.json();
        console.log('[GeneratedDocuments] Template loaded:', { hasHtml: !!template.htmlTemplate, hasCss: !!template.cssTemplate });
        setPreviewTemplate({ html: template.htmlTemplate, css: template.cssTemplate });
      } else {
        const errText = await templateRes.text();
        console.error('[GeneratedDocuments] Template fetch failed:', errText);
      }
      // Fetch revisions using originalResumeId (which points to the Resume document)
      console.log('[GeneratedDocuments] Fetching revisions:', doc.originalResumeId);
      const revRes = await fetch(`/api/resumes/revisions/${doc.originalResumeId}`, {
        headers: { Authorization: `Bearer ${localStorage.getItem('auth_token')}` },
      });
      console.log('[GeneratedDocuments] Revisions response:', revRes.status, revRes.ok);
      if (revRes.ok) {
        const revData = await revRes.json();
        console.log('[GeneratedDocuments] Revisions loaded:', revData.revisions?.length || 0);
        setPreviewRevisions(revData.revisions || []);
      } else {
        const errText = await revRes.text();
        console.error('[GeneratedDocuments] Revisions fetch failed:', errText);
      }
    } catch (err) {
      console.error('[GeneratedDocuments] Failed to load preview data:', err);
    } finally {
      setPreviewLoading(false);
    }
  };

  const closePreview = () => {
    setPreviewDoc(null);
    setPreviewTemplate(null);
    setPreviewRevisions([]);
  };

  const backUrl = jobId ? `/jobs/${jobId}` : '/jobs';

  return (
    <div className="layer-panel p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <button
            type="button"
            onClick={() => navigate(backUrl)}
            className="text-sm text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 mb-2 inline-flex items-center gap-1"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
            Back
          </button>
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">
            Generated Documents {jobId && <span className="text-xs font-normal text-slate-500 ml-2">(Job: {jobId.slice(0, 8)}...)</span>}
          </h2>
        </div>
      </div>

      {/* Messages */}
      {error && (
        <div className="p-3 rounded border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 text-sm flex items-center justify-between">
          <span>{error}</span>
          <button onClick={() => setError(null)} className="text-red-500 hover:text-red-700">×</button>
        </div>
      )}
      {message && (
        <div className="p-3 rounded border border-green-200 dark:border-green-900 bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-300 text-sm flex items-center justify-between">
          <span>{message}</span>
          <button onClick={() => setMessage(null)} className="text-green-500 hover:text-green-700">×</button>
        </div>
      )}

      {/* Document list */}
      {loading ? (
        <div className="text-center text-sm text-slate-500 dark:text-slate-400 py-8">Loading documents…</div>
      ) : docs.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50 p-8 text-center">
          <svg className="w-12 h-12 mx-auto text-slate-300 dark:text-slate-600 mb-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>
          <p className="text-sm text-slate-500 dark:text-slate-400">No generated documents yet.</p>
          <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">
            Generate a tailored resume or cover letter from a job detail page.
          </p>
        </div>
      ) : (
        <div className="rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/50">
              <tr>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Document</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Type</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Status</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Job</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Template</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Created</th>
                <th className="px-4 py-2 text-right text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {docs.map((doc) => (
                <tr key={doc.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/30">
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-700 dark:text-slate-200 truncate max-w-xs">
                      {doc.type === 'resume'
                        ? (doc.canonicalContent as any)?.basics?.name || 'Tailored Resume'
                        : (doc.canonicalContent as any)?.header?.companyName || 'Cover Letter'}
                    </div>
                    <div className="text-xs text-slate-400 dark:text-slate-500 font-mono">{doc.id.slice(0, 8)}…</div>
                  </td>
                  <td className="px-4 py-3">{getTypeBadge(doc.type)}</td>
                  <td className="px-4 py-3">{getStatusBadge(doc.status)}</td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-400 truncate max-w-xs">
                    {doc.jobId ? doc.jobId.slice(0, 8) + '…' : '—'}
                  </td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-400 text-xs truncate max-w-xs">
                    {doc.templateName || '—'}
                  </td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {formatDate(doc.createdAt)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex items-center justify-end gap-2">
                      <button
                        onClick={() => handleExpand(doc.id)}
                        className="px-2.5 py-1.5 rounded text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition"
                      >
                        {expandingId === doc.id ? 'Collapse' : 'Expand'}
                      </button>
                      {doc.type === 'resume' && (doc.status === 'approved' || doc.status === 'exported') && (
                        <>
                          {console.log('[GeneratedDocuments] Rendering Preview button for doc:', doc.id, 'status:', doc.status)}
                          <button
                          onClick={() => handlePreview(doc)}
                          disabled={previewLoading}
                          className="px-2.5 py-1.5 rounded text-xs font-medium bg-purple-600 text-white hover:bg-purple-700 transition disabled:opacity-50"
                        >
                          {previewLoading ? 'Loading...' : 'Preview'}
                        </button>
                        </>
                      )}
                      {doc.status === 'draft' && (
                        <button
                          onClick={() => handleApprove(doc.id)}
                          className="px-2.5 py-1.5 rounded text-xs font-medium bg-green-600 text-white hover:bg-green-700 transition"
                        >
                          Approve
                        </button>
                      )}
                      {(doc.status === 'approved' || doc.status === 'exported') && (
                        <>
                          <button
                            onClick={() => handleExport(doc.id, 'pdf')}
                            className="px-2.5 py-1.5 rounded text-xs font-medium bg-red-600 text-white hover:bg-red-700 transition"
                          >
                            PDF
                          </button>
                          <button
                            onClick={() => handleExport(doc.id, 'docx')}
                            className="px-2.5 py-1.5 rounded text-xs font-medium bg-blue-600 text-white hover:bg-blue-700 transition"
                          >
                            DOCX
                          </button>
                          <button
                            onClick={() => handleExport(doc.id, 'html')}
                            className="px-2.5 py-1.5 rounded text-xs font-medium bg-gray-600 text-white hover:bg-gray-700 transition"
                          >
                            HTML
                          </button>
                        </>
                      )}
                      <button
                        onClick={() => handleDelete(doc.id, doc.templateName || doc.id.slice(0, 8))}
                        className="px-2.5 py-1.5 rounded text-xs font-medium bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400 hover:bg-red-200 dark:hover:bg-red-900/50 transition"
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {/* Expanded content */}
          {expandingId && expandedContent && (
            <tr className="bg-slate-50 dark:bg-slate-800/50">
              <td colSpan={7} className="p-4">
                <div className="space-y-4">
                  {expandedContent.type === 'resume' && (
                    <div className="prose dark:prose-invert max-w-none">
                      <h3 className="text-lg font-semibold">Tailored Resume</h3>
                      <pre className="text-xs bg-slate-100 dark:bg-slate-800 p-4 rounded overflow-auto max-h-96">
                        {JSON.stringify(expandedContent.canonicalContent, null, 2)}
                      </pre>
                    </div>
                  )}
                  {expandedContent.type === 'cover-letter' && (
                    <div className="prose dark:prose-invert max-w-none">
                      <h3 className="text-lg font-semibold">Cover Letter</h3>
                      <div
                        className="whitespace-pre-wrap font-serif border border-slate-200 dark:border-slate-700 rounded-lg p-6 bg-white dark:bg-slate-800 max-h-96 overflow-auto"
                        dangerouslySetInnerHTML={{
                          __html: (expandedContent.canonicalContent as any)?.htmlPreview || '',
                        }}
                      />
                      <details className="mt-4">
                        <summary className="cursor-pointer text-sm text-slate-500">View Canonical JSON</summary>
                        <pre className="text-xs bg-slate-100 dark:bg-slate-800 p-4 rounded overflow-auto max-h-96 mt-2">
                          {JSON.stringify(expandedContent.canonicalContent, null, 2)}
                        </pre>
                      </details>
                    </div>
                  )}
                </div>
              </td>
            </tr>
          )}
        </div>
      )}

      {/* Preview Modal for Resumes */}
      {previewDoc && previewTemplate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50"
          onClick={closePreview}
          role="dialog"
          aria-modal="true"
          aria-labelledby="preview-title"
        >
          <div
            className="bg-white dark:bg-gray-800 rounded-xl shadow-xl max-w-5xl w-full max-h-[90vh] overflow-auto"
            onClick={e => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700 sticky top-0 bg-white dark:bg-gray-800 z-10">
              <div className="flex items-center gap-4">
                <h3 id="preview-title" className="text-lg font-semibold text-gray-900 dark:text-white">
                  Preview: {previewDoc.type === 'resume'
                    ? (previewDoc.canonicalContent as any)?.basics?.name || 'Tailored Resume'
                    : (previewDoc.canonicalContent as any)?.header?.companyName || 'Cover Letter'}
                </h3>
                {/* Version/Revision Info */}
                {previewRevisions.length > 0 && (
                  <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
                    <span className="px-2 py-0.5 bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300 rounded">
                      v{previewRevisions.length}
                    </span>
                    <span className="text-xs">({previewRevisions.length} revision{previewRevisions.length !== 1 ? 's' : ''})</span>
                  </div>
                )}
              </div>
              <button
                onClick={closePreview}
                className="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
                aria-label="Close preview"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            {/* Modal Content */}
            <div className="p-4">
              {/* Revision History */}
              {previewRevisions.length > 0 && (
                <details className="mb-4">
                  <summary className="cursor-pointer font-medium text-gray-900 dark:text-white flex items-center gap-2">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    Revision History ({previewRevisions.length})
                  </summary>
                  <div className="mt-3 space-y-2">
                    {previewRevisions.map((rev, idx) => (
                      <div
                        key={rev.id}
                        className={`p-3 rounded-lg border transition-colors ${
                          idx === 0
                            ? 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800'
                            : 'bg-gray-50 dark:bg-gray-800/50 border-gray-200 dark:border-gray-700'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            {idx === 0 && (
                              <span className="px-1.5 py-0.5 text-xs font-medium bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300 rounded">
                                Current
                              </span>
                            )}
                            <span className="font-medium text-gray-900 dark:text-white">{rev.name}</span>
                            {rev.jobTitle && (
                              <span className="text-sm text-gray-500 dark:text-gray-400">→ {rev.jobTitle}</span>
                            )}
                          </div>
                          <div className="flex items-center gap-3 text-xs text-gray-500 dark:text-gray-400">
                            <span>v{previewRevisions.length - idx}</span>
                            <span>{new Date(rev.createdAt).toLocaleDateString()}</span>
                            <span>{rev.template}</span>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </details>
              )}

              {/* Template Preview */}
              <div className="border border-gray-200 dark:border-gray-700 rounded-lg overflow-hidden">
                <iframe
                  srcDoc={`
                    <!DOCTYPE html>
                    <html>
                    <head>
                      <meta charset="UTF-8">
                      <meta name="viewport" content="width=device-width, initial-scale=1.0">
                      <style>${previewTemplate.css}</style>
                    </head>
                    <body>
                      ${previewTemplate.html}
                    </body>
                    </html>
                  `}
                  className="w-full min-h-[600px] border-0"
                  title="Resume preview"
                  sandbox="allow-scripts allow-same-origin"
                />
              </div>

              {/* Export Buttons in Modal */}
              <div className="mt-4 flex justify-end gap-3">
                <button
                  onClick={() => handleExport(previewDoc.id, 'pdf')}
                  className="px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg"
                >
                  Export PDF
                </button>
                <button
                  onClick={() => handleExport(previewDoc.id, 'docx')}
                  className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg"
                >
                  Export DOCX
                </button>
                <button
                  onClick={() => handleExport(previewDoc.id, 'html')}
                  className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 rounded-lg"
                >
                  Export HTML
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}