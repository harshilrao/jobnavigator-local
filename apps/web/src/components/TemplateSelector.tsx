import type { ResumeTemplateView } from '../lib/api';

export function TemplateSelector({ templates, selectedId, onSelect }: {
  templates: ResumeTemplateView[];
  selectedId?: string;
  onSelect: (templateId: string) => void;
}) {
  if (templates.length === 1) {
    const [template] = templates;
    return (
      <div>
        <p className="font-semibold text-slate-900 dark:text-white">{template.name}</p>
        {template.description && <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{template.description}</p>}
      </div>
    );
  }
  return (
    <label className="block space-y-1.5 text-sm font-medium">
      <span className="sr-only">Resume template</span>
      <select
        value={selectedId ?? ''}
        onChange={event => onSelect(event.target.value)}
        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-900"
      >
        <option value="" disabled>{templates.length ? 'Choose a template' : 'No templates available'}</option>
        {templates.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
      </select>
    </label>
  );
}
