import Dexie, { type Table } from 'dexie';

export interface Category {
  id: string;
  name: string;
  hexColor: string;
}

export interface HighlightRect {
  x: number; // 0..1 relative to page width
  y: number; // 0..1 relative to page height
  w: number; // 0..1 relative to page width
  h: number; // 0..1 relative to page height
}

export interface DocumentRecord {
  id: string;
  title: string;
  pages: string[];
  wordCount: number;
  summary: string;
  summaryChunksDone: number;
  summaryTotalChunks: number;
  createdAt: number;
  pdfData?: ArrayBuffer;
}

export interface Highlight {
  id: string;
  docId: string;
  pageNumber: number;
  startOffset: number;
  endOffset: number;
  colorId: string;
  text: string;
  createdAt: number;
  rects?: HighlightRect[];
}

export interface AppSettings {
  id: 'main';
  geminiApiKey: string;
  consentGiven: boolean;
}

class PrismReadDB extends Dexie {
  categories!: Table<Category, string>;
  documents!: Table<DocumentRecord, string>;
  highlights!: Table<Highlight, string>;
  settings!: Table<AppSettings, string>;

  constructor() {
    super('PrismReadDB');
    this.version(1).stores({
      categories: 'id, name',
      documents: 'id, title, createdAt',
      highlights: 'id, docId, pageNumber, colorId, createdAt',
      settings: 'id',
    });
  }
}

export const db = new PrismReadDB();

export async function seedDefaultsIfEmpty() {
  const count = await db.categories.count();
  if (count === 0) {
    await db.categories.bulkAdd([
      { id: 'cat-yellow', name: 'Key Idea', hexColor: '#facc15' },
      { id: 'cat-green', name: 'Definition', hexColor: '#4ade80' },
      { id: 'cat-blue', name: 'Exam / Formula', hexColor: '#60a5fa' },
      { id: 'cat-pink', name: 'Question', hexColor: '#f472b6' },
    ]);
  }
}

export async function wipeAllLocalData() {
  await db.transaction('rw', [db.categories, db.documents, db.highlights, db.settings], async () => {
    await db.highlights.clear();
    await db.documents.clear();
    await db.categories.clear();
    await db.settings.clear();
  });
  await seedDefaultsIfEmpty();
}