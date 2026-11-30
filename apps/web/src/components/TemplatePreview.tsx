import { useMemo } from 'react';
import type { CanonicalResume } from '../lib/api';

interface TemplatePreviewProps {
  /** Resume data to render */
  resume: CanonicalResume;
  /** Template HTML with Handlebars-style placeholders */
  htmlTemplate: string;
  /** Template CSS */
  cssTemplate: string;
  /** Label for the preview */
  label: string;
  /** Optional: highlight changes (for comparison) */
  highlightChanges?: boolean;
}

interface TemplatePreviewSideBySideProps {
  originalResume: CanonicalResume;
  tailoredResume: CanonicalResume;
  htmlTemplate: string;
  cssTemplate: string;
  originalLabel?: string;
  tailoredLabel?: string;
}

/**
 * Simple Handlebars-like template renderer
 * Supports {{variable}}, {{#if condition}}...{{/if}}, {{#each array}}...{{/each}}, {{join array separator}}
 */
function renderTemplate(template: string, data: CanonicalResume): string {
  let result = template;

  // Helper to get nested property - using type assertion for flexible access
  const getValue = (obj: unknown, path: string): unknown => {
    return path.split('.').reduce((acc: unknown, part: string) => {
      if (acc === null || acc === undefined) return undefined;
      if (Array.isArray(acc)) {
        // Handle array index access
        const idx = parseInt(part, 10);
        return isNaN(idx) ? undefined : acc[idx];
      }
      return (acc as Record<string, unknown>)[part];
    }, obj);
  };

  // Replace {{#each array}}...{{/each}}
  result = result.replace(/\{\{#each\s+(\w+(?:\.\w+)*)\}\}([\s\S]*?)\{\{\/each\}\}/g, (match, path, content) => {
    const array = getValue(data, path) as Array<Record<string, unknown>> | undefined;
    if (!array || !Array.isArray(array) || array.length === 0) return '';
    return array.map((item, idx) => {
      let itemContent = content;
      // Replace {{this}} with current item
      itemContent = itemContent.replace(/\{\{this\}\}/g, JSON.stringify(item));
      // Replace {{property}} with item.property
      itemContent = itemContent.replace(/\{\{(\w+)\}\}/g, (_match: string, prop: string) => {
        const val = item[prop];
        return val !== undefined && val !== null ? String(val) : '';
      });
      // Replace {{#if property}}...{{/if}}
      itemContent = itemContent.replace(/\{\{#if\s+(\w+)\}\}([\s\S]*?)\{\{\/if\}\}/g, (_match: string, prop: string, ifContent: string) => {
        const val = item[prop];
        return val ? ifContent : '';
      });
      // Replace {{join array ", "}}
      itemContent = itemContent.replace(/\{\{join\s+(\w+)\s+([^}]+)\}\}/g, (_match: string, arrProp: string, separator: string) => {
        const arr = item[arrProp];
        if (Array.isArray(arr)) return arr.join(separator.trim().replace(/^["']|["']$/g, ''));
        return '';
      });
      // Replace {{@index}} with index
      itemContent = itemContent.replace(/\{\{@index\}\}/g, String(idx));
      return itemContent;
    }).join('');
  });

  // Replace {{#if condition}}...{{/if}}
  result = result.replace(/\{\{#if\s+([^}]+)\}\}([\s\S]*?)\{\{\/if\}\}/g, (_match: string, condition: string, content: string) => {
    const val = getValue(data, condition.trim());
    return val ? content : '';
  });

  // Replace {{join array ", "}}
  result = result.replace(/\{\{join\s+(\w+(?:\.\w+)*)\s+([^}]+)\}\}/g, (_match: string, path: string, separator: string) => {
    const array = getValue(data, path) as Array<string | number> | undefined;
    if (!array || !Array.isArray(array)) return '';
    return array.join(separator.trim().replace(/^["']|["']$/g, ''));
  });

  // Replace {{variable}} with actual values
  result = result.replace(/\{\{([^}]+)\}\}/g, (_match: string, path: string) => {
    const val = getValue(data, path.trim());
    if (val === undefined || val === null) return '';
    if (typeof val === 'object') return JSON.stringify(val);
    return String(val);
  });

  return result;
}

function escapeHtml(unsafe: string): string {
  return unsafe
    .replace(/&/g, '&')
    .replace(/</g, '<')
    .replace(/>/g, '>')
    .replace(/"/g, '"')
    .replace(/'/g, '&#039;');
}

/**
 * Single template preview component
 */
export function TemplatePreview({
  resume,
  htmlTemplate,
  cssTemplate,
  label,
  highlightChanges = false,
}: TemplatePreviewProps) {
  const renderedHtml = useMemo(() => renderTemplate(htmlTemplate, resume), [htmlTemplate, resume]);

  return (
    <div className="flex flex-col h-full">
      <div className="px-4 py-2 bg-gray-50 dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
        <h3 className="font-medium text-gray-900 dark:text-white">{label}</h3>
        <span className="text-xs text-gray-500 dark:text-gray-400">{resume.basics.name}</span>
      </div>
      <div className="flex-1 overflow-auto p-4 bg-white dark:bg-gray-900">
        <style dangerouslySetInnerHTML={{ __html: cssTemplate }} />
        <div
          className="prose dark:prose-invert max-w-none"
          dangerouslySetInnerHTML={{ __html: renderedHtml }}
        />
      </div>
    </div>
  );
}

/**
 * Side-by-side template comparison component
 */
export function TemplatePreviewSideBySide({
  originalResume,
  tailoredResume,
  htmlTemplate,
  cssTemplate,
  originalLabel = 'Original Resume',
  tailoredLabel = 'Tailored Resume',
}: TemplatePreviewSideBySideProps) {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 h-[70vh] max-h-[70vh]">
      <TemplatePreview
        resume={originalResume}
        htmlTemplate={htmlTemplate}
        cssTemplate={cssTemplate}
        label={originalLabel}
      />
      <TemplatePreview
        resume={tailoredResume}
        htmlTemplate={htmlTemplate}
        cssTemplate={cssTemplate}
        label={tailoredLabel}
      />
    </div>
  );
}