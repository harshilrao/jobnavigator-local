import { posix } from 'node:path';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';

const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const officeRel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** Keep Word's printed wording and the destinations behind labelled links. */
export async function docxSource(buffer: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const parser = new DOMParser();
  const readPart = async (path: string) => {
    const xml = await zip.file(path)?.async('string');
    return xml ? parser.parseFromString(xml, 'application/xml') : undefined;
  };
  const readRelationships = async (path: string) => {
    const xml = await readPart(posix.join(posix.dirname(path), '_rels', posix.basename(path) + '.rels'));
    return new Map(Array.from(xml?.getElementsByTagNameNS('*', 'Relationship') ?? [])
      .map(rel => [rel.getAttribute('Id'), rel.getAttribute('Target')]));
  };
  const bodyPath = 'word/document.xml';
  const body = await readPart(bodyPath);
  if (!body) return '';
  const bodyLinks = await readRelationships(bodyPath);
  function partText(root: Element, links: Map<string | null, string | null>): string {
    function read(node: Element): string {
      if (node.namespaceURI === word) {
        switch (node.localName) {
          case 't': return node.textContent ?? '';
          case 'tab': return '\t';
          case 'br': case 'cr': return '\n';
          case 'del': case 'moveFrom': case 'instrText': return '';
        }
      }
      const content = Array.from(node.childNodes).filter(child => child.nodeType === 1)
        .map(child => read(child as Element)).join('');
      if (node.namespaceURI !== word) return content;
      if (node.localName === 'hyperlink') {
        const url = links.get(node.getAttributeNS(officeRel, 'id'));
        if (url && /^(?:https?:\/\/|mailto:)/i.test(url) && !content.includes(url)) return content + ' ' + url;
      }
      if (node.localName === 'p') {
        const style = node.getElementsByTagNameNS(word, 'pStyle')[0]?.getAttributeNS(word, 'val') ?? '';
        const bullet = node.getElementsByTagNameNS(word, 'numPr').length || /^ListBullet/i.test(style) ? '• ' : '';
        return content.trim() ? bullet + content + '\n' : '\n';
      }
      return content;
    }
    return read(root).trim();
  }
  const margins = async (kind: 'header' | 'footer') => {
    const targets = Array.from(body.getElementsByTagNameNS(word, kind + 'Reference'))
      .map(ref => bodyLinks.get(ref.getAttributeNS(officeRel, 'id'))).filter((value): value is string => Boolean(value));
    const sections: string[] = [];
    for (const target of new Set(targets)) {
      const path = target.startsWith('/') ? target.slice(1) : posix.join('word', target);
      const part = await readPart(path);
      if (part) sections.push(partText(part.documentElement, await readRelationships(path)));
    }
    return [...new Set(sections)].join('\n');
  };
  return [await margins('header'), partText(body.documentElement, bodyLinks), await margins('footer')].filter(Boolean).join('\n');
}
