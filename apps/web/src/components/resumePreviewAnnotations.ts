import { jobKeywordSpellings } from '@jobnavigator/shared';
import { resumeReviewSections, type ResumeReviewSection } from './resumeReviewSections';

type Range = { start: number; end: number };
const blockSelector = 'h1,h2,h3,h4,p,li';
const terms = (value: string) => [...value.matchAll(/[\p{L}\p{N}+#]+(?:\.[\p{L}\p{N}]+)*/gu)];

function editedWords(before: string, after: string): Range[] {
  if (before === after) return [];
  const left = terms(before);
  const right = terms(after);
  if (left.length * right.length > 20_000) return [{ start: 0, end: after.length }];
  const lcs = Array.from({ length: left.length + 1 }, () => new Uint16Array(right.length + 1));
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      lcs[i][j] = left[i][0] === right[j][0] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const matched = new Set<number>();
  for (let i = 0, j = 0; i < left.length && j < right.length;) {
    if (left[i][0] === right[j][0]) {
      matched.add(j++);
      i++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) i++;
    else j++;
  }
  return right.flatMap((match, index) =>
    matched.has(index) ? [] : [{ start: match.index, end: match.index + match[0].length }]);
}

function textBlocks(document: Document) {
  const groups = new Map<string, Element[]>();
  let sectionHeading = '';
  let entryHeading = '';
  for (const block of document.body.querySelectorAll(blockSelector)) {
    if (block.querySelector(blockSelector)) continue;
    if (block.tagName === 'H2') {
      sectionHeading = block.textContent ?? '';
      entryHeading = '';
    } else if (block.tagName === 'H3') {
      entryHeading = block.textContent ?? '';
    }
    const section = block.closest('section');
    const role = block.closest('article');
    const sectionLabel = section ? section.querySelector('h2')?.textContent ?? '' : sectionHeading;
    const entry = role && section
      ? Array.from(section.querySelectorAll('article')).indexOf(role)
      : block.tagName === 'H3' ? '' : entryHeading;
    const key = JSON.stringify([sectionLabel, entry, block.tagName]);
    const blocks = groups.get(key) ?? [];
    blocks.push(block);
    groups.set(key, blocks);
  }
  return groups;
}

function annotateBlock(document: Document, block: Element, keywords: Range[], edits: Range[]) {
  if (!keywords.length && !edits.length) return;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  let offset = 0;
  for (const node of nodes) {
    const value = node.data;
    const end = offset + value.length;
    const local = (ranges: Range[]) => ranges.filter(range => range.start < end && range.end > offset);
    const matchingKeywords = local(keywords);
    const matchingEdits = local(edits);
    if (matchingKeywords.length || matchingEdits.length) {
      const stops = new Set([offset, end]);
      for (const range of [...matchingKeywords, ...matchingEdits]) {
        stops.add(Math.max(offset, range.start));
        stops.add(Math.min(end, range.end));
      }
      const bounds = [...stops].sort((a, b) => a - b);
      const output = document.createDocumentFragment();
      bounds.slice(0, -1).forEach((start, index) => {
        const text = value.slice(start - offset, bounds[index + 1] - offset);
        const keyword = matchingKeywords.some(range => range.start <= start && start < range.end);
        const edited = matchingEdits.some(range => range.start <= start && start < range.end);
        if (!keyword && !edited) {
          output.append(text);
          return;
        }
        const marker = document.createElement(keyword ? 'mark' : 'span');
        if (keyword) marker.dataset.resumeKeyword = '';
        if (edited) marker.dataset.resumeEdit = '';
        marker.textContent = text;
        output.append(marker);
      });
      node.replaceWith(output);
    }
    offset = end;
  }
}

function focusResumeSection(document: Document, section: ResumeReviewSection) {
  const labels: readonly string[] = resumeReviewSections.find(item => item.id === section)?.headings ?? [];
  const heading = section === 'contact' ? document.body.querySelector('h1')
    : Array.from(document.body.querySelectorAll('h2,h3')).find(item => labels.includes(item.textContent?.trim().toLowerCase() ?? ''));
  if (!heading) return;
  const container = heading.closest(section === 'contact' ? 'header' : 'section');
  if (container?.parentElement && container.querySelectorAll('h2').length <= 1) {
    container.setAttribute('data-resume-review-focus', '');
    for (const sibling of container.parentElement.children) {
      if (sibling !== container && sibling.matches('section') && sibling.querySelector('h2,h3')) {
        sibling.setAttribute('data-resume-review-context', '');
      }
    }
    return;
  }

  heading.setAttribute('data-resume-review-focus', '');
  // Older templates may use a flat list of heading and content siblings.
  if (!heading.parentElement || !heading.matches('h1,h2')) return;
  let inOtherSection = false;
  for (const sibling of heading.parentElement.children) {
    if (sibling.matches('h2')) inOtherSection = sibling !== heading;
    if (inOtherSection) sibling.setAttribute('data-resume-review-context', '');
  }
}

/** Annotate only the review iframe. Persisted and exported HTML use the plain template renderer. */
export function annotateResumePreview(html: string, originalHtml: string | undefined, jobTerms: string[], section?: ResumeReviewSection): string {
  const parser = new DOMParser();
  const document = parser.parseFromString(html, 'text/html');
  const baseline = originalHtml ? textBlocks(parser.parseFromString(originalHtml, 'text/html')) : undefined;
  const needles = [...new Set(jobTerms.flatMap(jobKeywordSpellings).map(term => term.trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map(term => term.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'));
  const pattern = needles.length
    ? new RegExp('(?<![\\p{L}\\p{N}_])(?:' + needles.join('|') + ')(?![\\p{L}\\p{N}_])', 'giu')
    : undefined;

  for (const [key, blocks] of textBlocks(document)) {
    const previous = (baseline?.get(key) ?? []).map(block => block.textContent ?? '');
    blocks.forEach((block, index) => {
      const text = block.textContent ?? '';
      const keywords = pattern ? [...text.matchAll(pattern)].map(match => ({ start: match.index, end: match.index + match[0].length })) : [];
      const edits = baseline && !previous.includes(text) && !/^H[12]$/.test(block.tagName)
        ? editedWords(previous[index] ?? '', text) : [];
      annotateBlock(document, block, keywords, edits);
    });
  }
  if (section) {
    document.body.setAttribute('data-resume-review-overlay', '');
    focusResumeSection(document, section);
  }
  const style = document.createElement('style');
  style.textContent = '[data-resume-keyword]{background:#fef08a;color:inherit}[data-resume-edit]{color:#1d4ed8;font-weight:600}'
    + '[data-resume-review-focus]{outline:2px solid #6366f1;outline-offset:4px}[data-resume-review-context]{display:none!important}'
    + '@media (min-height:25rem){body[data-resume-review-overlay]{padding-bottom:27rem!important}}';
  document.head.append(style);
  return '<!doctype html>' + document.documentElement.outerHTML;
}
