import { db, type Category, type DocumentRecord, type Highlight } from './db';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

interface BackupPayload {
  schemaVersion: 1;
  exportedAt: string;
  categories: Category[];
  documents: DocumentRecord[];
  highlights: Highlight[];
}

export async function exportBackupJSON(): Promise<void> {
  const [categories, documents, highlights] = await Promise.all([
    db.categories.toArray(),
    db.documents.toArray(),
    db.highlights.toArray(),
  ]);

  // Note: API key is intentionally EXCLUDED from backups for security
  const payload: BackupPayload = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    categories,
    documents,
    highlights,
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `prism-read-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export async function importBackupJSON(file: File): Promise<{ importedDocs: number; importedHighlights: number }> {
  const raw = await file.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON file.');
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Backup file must be a JSON object.');
  }

  const data = parsed as Record<string, unknown>;
  if (
    data.schemaVersion !== 1 ||
    !Array.isArray(data.categories) ||
    !Array.isArray(data.documents) ||
    !Array.isArray(data.highlights)
  ) {
    throw new Error('Unsupported or corrupted backup format.');
  }

  // Validate categories (max 10, valid hex colour)
  const validCategories: Category[] = data.categories.slice(0, 10).map((c) => {
    const item = c as Record<string, unknown>;
    if (
      typeof item.id !== 'string' ||
      typeof item.name !== 'string' ||
      typeof item.hexColor !== 'string' ||
      !HEX_COLOR_RE.test(item.hexColor)
    ) {
      throw new Error('Invalid category entry in backup.');
    }
    return { id: item.id, name: item.name.slice(0, 40), hexColor: item.hexColor };
  });

  // Validate documents
  const validDocuments: DocumentRecord[] = data.documents.map((d) => {
    const item = d as Record<string, unknown>;
    if (typeof item.id !== 'string' || typeof item.title !== 'string' || !Array.isArray(item.pages)) {
      throw new Error('Invalid document entry in backup.');
    }
    return {
      id: item.id,
      title: item.title.slice(0, 200),
      pages: item.pages.filter((p): p is string => typeof p === 'string'),
      wordCount: typeof item.wordCount === 'number' ? item.wordCount : 0,
      summary: typeof item.summary === 'string' ? item.summary : '',
      summaryChunksDone: typeof item.summaryChunksDone === 'number' ? item.summaryChunksDone : 0,
      summaryTotalChunks: typeof item.summaryTotalChunks === 'number' ? item.summaryTotalChunks : 0,
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
    };
  });

  // Validate highlights
  const validHighlights: Highlight[] = data.highlights.map((h) => {
    const item = h as Record<string, unknown>;
    if (
      typeof item.id !== 'string' ||
      typeof item.docId !== 'string' ||
      typeof item.pageNumber !== 'number' ||
      typeof item.startOffset !== 'number' ||
      typeof item.endOffset !== 'number' ||
      typeof item.colorId !== 'string' ||
      typeof item.text !== 'string'
    ) {
      throw new Error('Invalid highlight entry in backup.');
    }
    return {
      id: item.id,
      docId: item.docId,
      pageNumber: item.pageNumber,
      startOffset: item.startOffset,
      endOffset: item.endOffset,
      colorId: item.colorId,
      text: item.text,
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
    };
  });

  await db.transaction('rw', [db.categories, db.documents, db.highlights], async () => {
    await db.categories.bulkPut(validCategories);
    await db.documents.bulkPut(validDocuments);
    await db.highlights.bulkPut(validHighlights);
  });

  return { importedDocs: validDocuments.length, importedHighlights: validHighlights.length };
}