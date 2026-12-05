import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

import { GridFSBucket, type Db } from 'mongodb';
import mongoose from 'mongoose';
import { docxSource } from './docxSource';
import { createHash } from 'node:crypto';
import { OriginalDocument, type OriginalDocumentDoc, type DocumentType, type TextExtractionStatus } from './document.model';

/** Count words in text (split by whitespace, filter empty). */
function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * pdf-parse and mammoth are CommonJS / dual modules. Use createRequire so ESM
 * resolution never throws "pdfParse is not a function" (the known failure mode
 * the build plan calls out).
 */
const pdfParseModule = require('pdf-parse');
type PdfPage = {
  getTextContent(): Promise<{ items: Array<{ str: string; transform: number[]; width: number; height: number }> }>;
  getAnnotations(): Promise<Array<{ subtype: string; url?: string; rect: number[] }>>;
};
const pdfParse: (buffer: Uint8Array, options: { pagerender: (page: PdfPage) => Promise<string> }) => Promise<{ text: string }> =
  typeof pdfParseModule === 'function'
    ? pdfParseModule
    : (pdfParseModule as { default?: unknown }).default ?? ((() => { throw new Error('pdf-parse did not export a function'); })());

const mammothModule = require('mammoth');
const mammoth = mammothModule as { extractRawText: (opts: { buffer: Buffer }) => Promise<{ value: string; messages: unknown[] }> };
const extractionVersion = 3;

function checksumBuffer(buffer: Buffer): string {
  return createHash('md5').update(buffer).digest('hex');
}

function getDb(): Db {
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error('MongoDB database not connected');
  }
  // mongoose bundles its own mongodb copy; its `connection.db` is typed against
  // that copy while `Db`/`GridFSBucket` above resolve to the hoisted copy. The
  // handles are the same object at runtime, so the cast is safe.
  return db as unknown as Db;
}

function getBucket(): GridFSBucket {
  return new GridFSBucket(getDb(), { bucketName: 'original_documents' });
}

export interface UploadedDocument {
  document: OriginalDocumentDoc;
  extractedText?: string;
  textExtractionStatus: TextExtractionStatus;
}

/**
 * Store a file's original bytes in GridFS (immutable), save metadata with a
 * checksum, and run text extraction. Never mutates the stored original;
 * version replacement appends a new GridFS file and archives the old one.
 */
export async function uploadDocument(
  ownerId: string,
  file: { originalname: string; mimetype: string; size: number; buffer: Buffer },
  documentType: DocumentType
): Promise<UploadedDocument> {
  const checksum = checksumBuffer(file.buffer);
  const bucket = getBucket();

  console.log(`[DOCUMENTS] Upload: type=${documentType} size=${file.size}`);

  // Upload original bytes to GridFS.
  const uploadStream = bucket.openUploadStream(file.originalname, {
    contentType: file.mimetype,
    metadata: { ownerId, documentType, checksum, uploadedAt: new Date().toISOString() },
  });
  await new Promise<void>((resolve, reject) => {
    uploadStream.end(file.buffer);
    uploadStream.on('finish', resolve);
    uploadStream.on('error', reject);
  });
  const gridFsFileId = uploadStream.id;

  // Existing active document for this owner+type?
  const existing = await OriginalDocument.findOne({
    ownerId,
    documentType,
    deletedAt: { $exists: false },
  }).sort({ version: -1 });

  let document: OriginalDocumentDoc;
  let extractedText: string | undefined;
  let status: TextExtractionStatus = 'missing';

  if (existing) {
    // Archive the current (active) version before creating the new one.
    existing.previousVersions.push({
      gridFsFileId: existing.gridFsFileId,
      checksum: existing.checksum,
      originalFilename: existing.originalFilename,
      size: existing.size,
      mimeType: existing.mimeType,
      uploadedAt: existing.createdAt ?? new Date(),
    });
    existing.version += 1;
    existing.gridFsFileId = gridFsFileId;
    existing.checksum = checksum;
    existing.originalFilename = file.originalname;
    existing.mimeType = file.mimetype;
    existing.size = file.size;
    existing.textExtractionStatus = 'pending';
    existing.extractedText = undefined;
    existing.extractionVersion = undefined;
    existing.deletedAt = undefined;
    document = await existing.save();
    console.log(`[DOCUMENTS] Versioned: docId=${document._id} version=${document.version} (archived previous)`);
  } else {
    document = await OriginalDocument.create({
      ownerId: new mongoose.Types.ObjectId(ownerId),
      originalFilename: file.originalname,
      mimeType: file.mimetype,
      size: file.size,
      checksum,
      documentType,
      gridFsFileId,
      version: 1,
      previousVersions: [],
      textExtractionStatus: 'pending',
      deletedAt: undefined,
    });
    console.log(`[DOCUMENTS] Created: docId=${document._id} version=1`);
  }

  // Text extraction (never crashes the upload; status reflects outcome).
  // pdf-parse/pdf.js requires a plain Uint8Array; Node.js Buffer is not reliably handled.
  const buffer = new Uint8Array(file.buffer.buffer, file.buffer.byteOffset, file.buffer.byteLength);
  try {
    const extracted = await extractText(buffer, file.mimetype, file.originalname);
    if (extracted && extracted.length > 0) {
      extractedText = extracted;
      status = 'complete';
      const words = countWords(extracted);
      console.log(`[DOCUMENTS] Extraction SUCCESS: docId=${document._id} chars=${extracted.length} words=${words}`);
    } else {
      status = 'missing';
      console.log(`[DOCUMENTS] Extraction EMPTY: docId=${document._id} no text extracted`);
    }
  } catch {
    status = 'failed';
    console.error(`[DOCUMENTS] Extraction failed: docId=${document._id}`);
  }

  document.textExtractionStatus = status;
  document.extractedText = extractedText;
  if (status === 'complete') document.extractionVersion = extractionVersion;
  await document.save();

  const words = extractedText ? countWords(extractedText) : 0;
  console.log(`[DOCUMENTS] Finalized: docId=${document._id} status=${status} extractedTextLen=${extractedText?.length ?? 0} words=${words}`);
  return { document, extractedText, textExtractionStatus: status };
}

/**
 * Extract text from PDF or DOCX. Returns empty string when nothing extractable.
 * Also detects type from filename extension as fallback for clients sending octet-stream.
 */
export async function extractText(buffer: Uint8Array, mimeType: string, filename?: string): Promise<string> {
  // Detect type from extension if mime is generic
  let effectiveMime = mimeType;
  if (mimeType === 'application/octet-stream' && filename) {
    const ext = filename.toLowerCase().slice(filename.lastIndexOf('.'));
    if (ext === '.pdf') effectiveMime = 'application/pdf';
    else if (ext === '.docx') effectiveMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    console.log(`[DOCUMENTS] extractText fallback: mime=${mimeType} -> effectiveMime=${effectiveMime} (from ext: ${ext})`);
  }

  console.log(`[DOCUMENTS] extractText start: mime=${effectiveMime} bytes=${buffer.length}`);
  if (effectiveMime === 'application/pdf') {
    const result = await pdfParse(buffer, { pagerender: async page => {
      const { items } = await page.getTextContent();
      const annotations = await page.getAnnotations().catch(() => []);
      const lines: Array<{ y: number; right: number; text: string; links: Set<string> }> = [];
      const unplaced = new Set<string>();
      for (const item of items) {
        const y = item.transform[5];
        const previous = lines[lines.length - 1];
        const x = item.transform[4];
        if (previous?.y === y) {
          const gap = x - previous.right;
          const separator = gap > Math.max(1, Math.abs(item.height) * 0.15) && !/\s$/.test(previous.text) && !/^\s/.test(item.str) ? ' ' : '';
          previous.text += separator + item.str;
          previous.right = x + item.width;
        } else lines.push({ y, right: x + item.width, text: item.str, links: new Set() });
      }
      for (const annotation of annotations) {
        const { url, rect } = annotation;
        if (annotation.subtype !== 'Link' || !url || !/^(?:https?:\/\/|mailto:)/i.test(url) || !rect) continue;
        const target = lines.find(line => line.y >= rect[1] - 2 && line.y <= rect[3] + 2);
        if (target) target.links.add(url);
        else unplaced.add(url);
      }
      return [...lines.map(line => [line.text, ...[...line.links].filter(url => !line.text.includes(url))].join(' ')),
        ...unplaced].join('\n');
    } });
    const text = result.text ?? '';
    console.log(`[DOCUMENTS] extractText PDF done: chars=${text.length}`);
    return text;
  }
  if (
    effectiveMime ===
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const text = await docxSource(buffer) || (await mammoth.extractRawText({ buffer: Buffer.from(buffer) })).value;
    console.log(`[DOCUMENTS] extractText DOCX done: chars=${text.length}`);
    return text;
  }
  console.log(`[DOCUMENTS] extractText unsupported mime: ${effectiveMime}`);
  return '';
}

/** Refresh older extractions from the original file before tailoring. */
export async function readResumeSource(document: Pick<OriginalDocumentDoc,
  '_id' | 'gridFsFileId' | 'mimeType' | 'originalFilename' | 'extractedText' | 'extractionVersion'>): Promise<string> {
  const saved = document.extractedText ?? '';
  if (document.extractionVersion === extractionVersion) return saved;
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of getBucket().openDownloadStream(document.gridFsFileId)) chunks.push(chunk);
    const text = await extractText(Uint8Array.from(Buffer.concat(chunks)), document.mimeType, document.originalFilename);
    if (!text.trim()) return saved;
    await OriginalDocument.updateOne({ _id: document._id, gridFsFileId: document.gridFsFileId },
      { $set: { extractedText: text, extractionVersion, textExtractionStatus: 'complete' } });
    return text;
  } catch {
    return saved;
  }
}

/**
 * Get a readable stream for the original file bytes plus metadata.
 * Returns null when no active document exists.
 */
export async function getDocumentStream(
  ownerId: string,
  documentId: string
): Promise<{ stream: import('stream').Readable; document: OriginalDocumentDoc } | null> {
  const document = await OriginalDocument.findOne({
    _id: documentId,
    ownerId,
    deletedAt: { $exists: false },
  });
  if (!document) return null;

  const bucket = getBucket();
  const stream = bucket.openDownloadStream(document.gridFsFileId);
  return { stream, document };
}

/**
 * List active documents for an owner (newest first).
 */
export async function listDocuments(ownerId: string): Promise<OriginalDocumentDoc[]> {
  return OriginalDocument.find({
    ownerId,
    deletedAt: { $exists: false },
  })
    .sort({ createdAt: -1 })
    .select('-extractedText') // don't return extracted text in lists
    .exec();
}

/**
 * Soft-delete a document (keeps GridFS bytes immutable, hides from listing).
 */
export async function deleteDocument(ownerId: string, documentId: string): Promise<boolean> {
  const result = await OriginalDocument.updateOne(
    { _id: documentId, ownerId, deletedAt: { $exists: false } },
    { $set: { deletedAt: new Date() } }
  );
  return result.modifiedCount > 0;
}

export { getDb, getBucket };
export type { OriginalDocumentDoc, DocumentType, TextExtractionStatus };
