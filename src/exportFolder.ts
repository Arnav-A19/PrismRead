import { PDFDocument, rgb } from 'pdf-lib';
import JSZip from 'jszip';
import type { Category, DocumentRecord, Highlight } from './db';

function hexToRgb(hex: string) {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return rgb(
    Number.isFinite(r) ? r : 0.98,
    Number.isFinite(g) ? g : 0.8,
    Number.isFinite(b) ? b : 0.08
  );
}

function safeName(name: string): string {
  return name.replace(/[<>:"/\\|?*]+/g, '_').trim() || 'PrismRead-Document';
}

export async function exportDocumentFolderZip(
  doc: DocumentRecord,
  highlights: Highlight[],
  categories: Category[]
): Promise<void> {
  const zip = new JSZip();
  const folderName = safeName(doc.title);
  const folder = zip.folder(folderName) ?? zip;

  const colorMap = new Map<string, Category>();
  for (const c of categories) colorMap.set(c.id, c);

  // 1. Export Highlighted PDF (if original PDF bytes exist)
  if (doc.pdfData) {
    const pdfDoc = await PDFDocument.load(doc.pdfData.slice(0));
    const pages = pdfDoc.getPages();

    for (const h of highlights) {
      const page = pages[h.pageNumber - 1];
      if (!page || !h.rects?.length) continue;

      const { width, height } = page.getSize();
      const hex = colorMap.get(h.colorId)?.hexColor ?? '#facc15';
      const color = hexToRgb(hex);

      for (const r of h.rects) {
        const rectW = r.w * width;
        const rectH = r.h * height;
        const rectX = r.x * width;
        // PDF coordinate origin (0,0) is bottom-left, whereas browser DOM is top-left
        const rectY = height - (r.y + r.h) * height;

        page.drawRectangle({
          x: rectX,
          y: rectY,
          width: rectW,
          height: rectH,
          color,
          opacity: 0.35,
        });
      }
    }

    const pdfBytes = await pdfDoc.save();
    folder.file(`${folderName} - Highlighted.pdf`, pdfBytes);
  }

  // 2. Export readable Highlights.md grouped by colour category
  const lines: string[] = [`# ${doc.title} — Highlights`, ''];
  if (highlights.length === 0) {
    lines.push('_No highlights yet._');
  } else {
    const grouped = new Map<string, Highlight[]>();
    for (const h of highlights) {
      const list = grouped.get(h.colorId) ?? [];
      list.push(h);
      grouped.set(h.colorId, list);
    }

    for (const [colorId, list] of grouped.entries()) {
      const cat = colorMap.get(colorId);
      lines.push(`## ${cat?.name ?? 'Notes'}`);
      const sorted = [...list].sort((a, b) => a.pageNumber - b.pageNumber);
      for (const h of sorted) {
        lines.push(`- **(p.${h.pageNumber})** ${h.text}`);
      }
      lines.push('');
    }
  }
  folder.file('Highlights.md', lines.join('\n'));

  // 3. Export Summary.md if generated
  if (doc.summary?.trim()) {
    folder.file('Summary.md', `# ${doc.title} — Summary\n\n${doc.summary.trim()}\n`);
  }

  // 4. Download the .zip folder
  const blob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${folderName}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}