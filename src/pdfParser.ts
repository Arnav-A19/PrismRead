import * as pdfjsLib from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;

export interface ParsedFile {
  title: string;
  pages: string[];
  wordCount: number;
  pdfData?: ArrayBuffer;
}

export async function parseUploadedFile(file: File): Promise<ParsedFile> {
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  const title = file.name.replace(/\.(pdf|txt)$/i, '').trim() || 'Untitled';

  if (!isPdf) {
    const rawText = await file.text();
    const cleaned = rawText.replace(/\r\n/g, '\n').trim();
    const pages = cleaned ? splitIntoPages(cleaned, 3000) : [''];
    const wordCount = cleaned.split(/\s+/).filter(Boolean).length;
    return { title, pages, wordCount };
  }

  const buffer = await file.arrayBuffer();
  // Clone before passing to pdf.js because pdf.js may detach the buffer it reads
  const pdfData = buffer.slice(0);

  const loadingTask = pdfjsLib.getDocument({ data: buffer });
  const pdf = await loadingTask.promise;

  const pages: string[] = [];
  let wordCount = 0;

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const pageText = content.items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    pages.push(pageText);
    wordCount += pageText ? pageText.split(/\s+/).filter(Boolean).length : 0;
  }

  return { title, pages, wordCount, pdfData };
}

function splitIntoPages(text: string, charsPerPage: number): string[] {
  const pages: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(i + charsPerPage, text.length);
    if (end < text.length) {
      const lastNewline = text.lastIndexOf('\n', end);
      if (lastNewline > i + charsPerPage * 0.5) end = lastNewline;
    }
    pages.push(text.slice(i, end).trim());
    i = end;
  }
  return pages;
}