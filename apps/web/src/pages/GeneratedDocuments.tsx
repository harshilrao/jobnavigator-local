import { useTabActive } from '@/layout/WorkspaceTabs';
import { Fragment, useState, useEffect, useCallback, useRef } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  listGeneratedDocuments,
  getGeneratedDocument,
  getGeneratedDocumentPreview,
  getResumeRevisions,
  approveGeneratedDocument,
  exportGeneratedDocument,
  deleteGeneratedDocument,
  type GeneratedDocumentView,
  type GeneratedDocumentType,
  type GeneratedDocumentStatus,
  type ResumeRevisionView,
} from '@/lib/api';
import { DocumentPreview } from '../components/TemplatePreview';
import { AutopilotLog } from '../components/AutopilotLog';
import { WorkspaceDialog } from '@/components/WorkspaceDialog';
import { WorkspaceIcon } from '@/layout/WorkspaceIcon';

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
  const visible = useTabActive();
  const navigate = useNavigate();
  const { jobId } = useParams<{ jobId?: string }>();
  const [docs, setDocs] = useState<GeneratedDocumentView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [expandingId, setExpandingId] = useState<string | null>(null);
  const [expandedContent, setExpandedContent] = useState<GeneratedDocumentView | null>(null);
  const expansionRequest = useRef(0);
  // Preview modal state
  const [previewDoc, setPreviewDoc] = useState<GeneratedDocumentView | null>(null);
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  const [previewRevisions, setPreviewRevisions] = useState<ResumeRevisionView[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);

  const load = useCallback(async () => {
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
    if (visible) void load();
  }, [load, visible]);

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
        pageSize: 'Letter',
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
    const request = ++expansionRequest.current;
    if (expandingId === id) {
      setExpandingId(null);
      setExpandedContent(null);
      return;
    }
    setExpandingId(id);
    setExpandedContent(null);
    try {
      const doc = await getGeneratedDocument(id);
      if (request === expansionRequest.current) setExpandedContent(doc);
    } catch (err) {
      console.error('Failed to load document details:', err);
      if (request === expansionRequest.current) setExpandingId(null);
    }
  };

  const handlePreview = async (doc: GeneratedDocumentView) => {
    setPreviewLoading(true);
    setError(null);
    try {
      const [preview, history] = await Promise.all([
        getGeneratedDocumentPreview(doc.id),
        doc.resumeId ? getResumeRevisions(doc.resumeId).catch(() => null) : null,
      ]);
      setPreviewHtml(preview.html);
      setPreviewRevisions(history?.revisions ?? []);
      setPreviewDoc(doc);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load document preview');
    } finally {
      setPreviewLoading(false);
    }
  };

  const closePreview = () => {
    setPreviewDoc(null);
    setPreviewHtml(null);
    setPreviewRevisions([]);
  };

  return (
    <div className="space-y-4">
      <header>
        {jobId && (
          <button
            type="button"
            onClick={() => navigate(`/jobs/${jobId}`)}
            className="workspace-touch-target mb-2 inline-flex items-center gap-1 text-sm font-medium text-indigo-700 hover:underline dark:text-indigo-300"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
            Back to job
          </button>
        )}
        <h1 className="workspace-heading">Tailored documents</h1>
      </header>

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
        <div className="workspace-records-frame layer-panel overflow-x-auto">
          <table role="table" aria-label="Tailored documents" className="workspace-records w-full text-sm">
            <thead role="rowgroup" className="bg-slate-50 dark:bg-slate-800/50">
              <tr role="row">
                <th role="columnheader" className="px-4 py-2 text-left text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Document</th>
                <th role="columnheader" className="px-4 py-2 text-left text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Type</th>
                <th role="columnheader" className="px-4 py-2 text-left text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Status</th>
                <th role="columnheader" className="px-4 py-2 text-left text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Job</th>
                <th role="columnheader" className="px-4 py-2 text-left text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Template</th>
                <th role="columnheader" className="px-4 py-2 text-left text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Created</th>
                <th role="columnheader" className="px-4 py-2 text-right text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase">Actions</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {docs.map((doc) => (
                <Fragment key={doc.id}>
                  <tr role="row" className="hover:bg-slate-50 dark:hover:bg-slate-800/30">
                    <td role="cell" className="workspace-record-title px-4 py-3">
                      <div className="font-medium text-slate-700 dark:text-slate-200 truncate max-w-xs">
                        {doc.type === 'resume'
                          ? (doc.canonicalContent as any)?.basics?.name || 'Tailored Resume'
                          : (doc.canonicalContent as any)?.header?.companyName || 'Cover Letter'}
                      </div>
                      <div className="hidden font-mono text-xs text-slate-500 lg:block dark:text-slate-400">{doc.id.slice(0, 8)}…</div>
                    </td>
                    <td role="cell" data-label="Type" className="px-4 py-3">{getTypeBadge(doc.type)}</td>
                    <td role="cell" data-label="Status" className="px-4 py-3">{getStatusBadge(doc.status)}</td>
                    <td role="cell" data-label="Job" className="px-4 py-3 text-slate-600 dark:text-slate-400 truncate max-w-xs">
                      {doc.jobId ? doc.jobId.slice(0, 8) + '…' : '—'}
                    </td>
                    <td role="cell" data-label="Template" className="px-4 py-3 text-slate-600 dark:text-slate-400 text-xs truncate max-w-xs">
                      {doc.templateName || '—'}
                    </td>
                    <td role="cell" data-label="Created" className="px-4 py-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {formatDate(doc.createdAt)}
                    </td>
                    <td role="cell" className="workspace-record-actions px-4 py-3 text-right">
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          onClick={() => handleExpand(doc.id)}
                          aria-expanded={expandingId === doc.id && expandedContent?.id === doc.id}
                                className="px-2.5 py-1.5 rounded text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition"
                              >
                                {expandingId === doc.id ? 'Collapse' : 'Expand'}
                              </button>
                              <button
                                onClick={() => handlePreview(doc)}
                                disabled={previewLoading}
                                className="rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                              >
                                Preview
                              </button>
                              {doc.hasAutopilot && doc.status === 'draft' && (
                                <Link className="rounded-lg border px-2.5 py-1.5 text-xs font-medium"
                                  to={'/jobs/' + doc.jobId + '/tailor?autopilot=' + doc.id}>Open Autopilot</Link>
                              )}
                              {doc.status === 'draft' && doc.type === 'cover-letter' && (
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
                                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-600 dark:hover:bg-slate-800"
                                  >
                                    PDF
                                  </button>
                                  <button
                                    onClick={() => handleExport(doc.id, 'docx')}
                                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-600 dark:hover:bg-slate-800"
                                  >
                                    DOCX
                                  </button>
                                  <button
                                    onClick={() => handleExport(doc.id, 'html')}
                                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-600 dark:hover:bg-slate-800"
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
                        {expandingId === doc.id && expandedContent?.id === doc.id && (
                    <tr role="row" className="bg-slate-50 dark:bg-slate-800/50">
                      <td role="cell" colSpan={7} className="workspace-record-detail p-4">
                        <div className="space-y-4">
                          {expandedContent.autopilotLog && <AutopilotLog events={expandedContent.autopilotLog} />}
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
                              {'header' in expandedContent.canonicalContent && (
                                <div className="whitespace-pre-wrap font-serif border border-slate-200 dark:border-slate-700 rounded-lg p-6 bg-white dark:bg-slate-800 max-h-96 overflow-auto">
                                  {expandedContent.canonicalContent.body.join('\n\n')}
                                </div>
                              )}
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
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Preview Modal for Resumes */}
      {previewDoc && previewHtml !== null && (
        <WorkspaceDialog titleId="preview-title" onDismiss={closePreview} wide>
          <div className="flex min-h-0 flex-col">
            <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 p-4 dark:border-slate-700">
              <div className="flex min-w-0 flex-wrap items-center gap-2 break-words">
                <h2 id="preview-title" className="text-lg font-semibold text-gray-900 dark:text-white">
                  Preview: {previewDoc.type === 'resume'
                    ? (previewDoc.canonicalContent as any)?.basics?.name || 'Tailored Resume'
                    : (previewDoc.canonicalContent as any)?.header?.companyName || 'Cover Letter'}
                </h2>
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
                type="button"
                className="workspace-icon-button"
                aria-label="Close preview"
              >
                <WorkspaceIcon name="close" />
              </button>
            </header>

            {/* Modal Content */}
            <div className="workspace-dialog-body p-3 sm:p-4">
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
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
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
                          <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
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

              <DocumentPreview html={previewHtml} title="Saved document preview" />

              {/* Export Buttons in Modal */}
              {previewDoc.status !== 'draft' && <div className="mt-4 flex flex-wrap justify-end gap-2">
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
              </div>}
            </div>
          </div>
        </WorkspaceDialog>
      )}
    </div>
  );
}
