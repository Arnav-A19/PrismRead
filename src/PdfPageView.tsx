import { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import 'pdfjs-dist/web/pdf_viewer.css';
import type { Category, Highlight, HighlightRect } from './db';

interface PdfPageViewProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  highlights: Highlight[];
  colorMap: Map<string, Category>;
  eraserMode: boolean;
  onAddHighlight: (pageNumber: number, text: string, rects: HighlightRect[]) => void;
  onErase: (ids: string[]) => void;
}

export function PdfPageView({
  pdfDoc,
  pageNumber,
  highlights,
  colorMap,
  eraserMode,
  onAddHighlight,
  onErase,
}: PdfPageViewProps) {
  const outerRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);

  const [size, setSize] = useState<{ width: number; height: number; scale: number } | null>(null);
  const [availableWidth, setAvailableWidth] = useState<number>(0);
  const [isVisible, setIsVisible] = useState<boolean>(pageNumber <= 2);

  useEffect(() => {
    const el = outerRef.current;
    if (!el) return;

    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setIsVisible(true);
        }
      },
      { rootMargin: '600px 0px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const el = outerRef.current;
    if (!el) return;

    const update = () => {
      const w = Math.floor(el.clientWidth);
      if (w > 50) {
        setAvailableWidth((prev) => (Math.abs(prev - w) > 8 ? w : prev));
      }
    };

    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!isVisible || !availableWidth) return;

    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    async function render() {
      const page = await pdfDoc.getPage(pageNumber);
      if (cancelled) return;

      const baseViewport = page.getViewport({ scale: 1 });
      const scale = Math.min(2.0, Math.max(0.5, availableWidth / baseViewport.width));
      const viewport = page.getViewport({ scale });
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      setSize({ width: viewport.width, height: viewport.height, scale });

      const canvas = canvasRef.current;
      const textLayerDiv = textLayerRef.current;
      if (!canvas || !textLayerDiv) return;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      renderTask = page.render({ canvasContext: ctx, canvas, viewport });
      await renderTask.promise.catch(() => {});
      if (cancelled) return;

      textLayerDiv.innerHTML = '';
      textLayerDiv.style.width = `${viewport.width}px`;
      textLayerDiv.style.height = `${viewport.height}px`;
      textLayerDiv.style.setProperty('--scale-factor', String(viewport.scale));
      textLayerDiv.style.setProperty('--total-scale-factor', String(viewport.scale));

      const textContent = await page.getTextContent();
      if (cancelled) return;

      const textLayer = new pdfjsLib.TextLayer({
        textContentSource: textContent,
        container: textLayerDiv,
        viewport,
      });
      await textLayer.render().catch(() => {});
    }

    render();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, pageNumber, availableWidth, isVisible]);

  function handleMouseUp() {
    if (eraserMode) return;
    const container = containerRef.current;
    if (!container) return;

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;

    const range = sel.getRangeAt(0);
    if (!container.contains(range.commonAncestorContainer)) return;

    const selectedText = sel.toString().trim();
    if (!selectedText) return;

    const containerRect = container.getBoundingClientRect();

    const rawRects: DOMRect[] = [];
    const walker = document.createTreeWalker(
      range.commonAncestorContainer,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode: (node) =>
          range.intersectsNode(node) && node.textContent?.trim()
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_REJECT,
      }
    );

    let currentNode: Node | null = walker.currentNode;
    if (currentNode.nodeType === Node.TEXT_NODE && range.intersectsNode(currentNode)) {
      const subRange = document.createRange();
      subRange.setStart(
        currentNode,
        currentNode === range.startContainer ? range.startOffset : 0
      );
      subRange.setEnd(
        currentNode,
        currentNode === range.endContainer ? range.endOffset : currentNode.textContent!.length
      );
      rawRects.push(...Array.from(subRange.getClientRects()));
    }

    while ((currentNode = walker.nextNode())) {
      const subRange = document.createRange();
      subRange.setStart(
        currentNode,
        currentNode === range.startContainer ? range.startOffset : 0
      );
      subRange.setEnd(
        currentNode,
        currentNode === range.endContainer ? range.endOffset : currentNode.textContent!.length
      );
      rawRects.push(...Array.from(subRange.getClientRects()));
    }

    const rects: HighlightRect[] = rawRects
      .filter(
        (r) =>
          r.width > 2 &&
          r.height > 4 &&
          r.height < containerRect.height * 0.15 &&
          r.width < containerRect.width * 0.98
      )
      .map((r) => ({
        x: (r.left - containerRect.left) / containerRect.width,
        y: (r.top - containerRect.top) / containerRect.height,
        w: r.width / containerRect.width,
        h: r.height / containerRect.height,
      }));

    if (!rects.length) return;

    onAddHighlight(pageNumber, selectedText, rects);
    sel.removeAllRanges();
  }

  return (
    <section className="paper-page pdf-page-wrap">
      <div className="page-tag">Page {pageNumber}</div>
      <div ref={outerRef} style={{ width: '100%' }}>
        <div
          ref={containerRef}
          className="pdf-page-container"
          style={{
            width: size ? `${size.width}px` : '100%',
            height: size ? `${size.height}px` : '700px',
            position: 'relative',
            margin: '0 auto',
            background: '#fff',
            boxShadow: '0 2px 12px rgba(0,0,0,0.08)',
            overflow: 'hidden',
          }}
          onMouseUp={handleMouseUp}
        >
          <canvas ref={canvasRef} style={{ display: 'block' }} />

          <div
            style={{
              position: 'absolute',
              inset: 0,
              pointerEvents: eraserMode ? 'auto' : 'none',
              zIndex: 2,
            }}
          >
            {highlights.map((h) => {
              const hex = colorMap.get(h.colorId)?.hexColor ?? '#facc15';
              return (h.rects ?? []).map((r, idx) => (
                <div
                  key={`${h.id}-${idx}`}
                  title={eraserMode ? 'Click to erase highlight' : undefined}
                  onClick={
                    eraserMode
                      ? (e) => {
                          e.stopPropagation();
                          onErase([h.id]);
                        }
                      : undefined
                  }
                  style={{
                    position: 'absolute',
                    left: `${r.x * 100}%`,
                    top: `${r.y * 100}%`,
                    width: `${r.w * 100}%`,
                    height: `${r.h * 100}%`,
                    backgroundColor: `${hex}55`,
                    borderRadius: 2,
                    mixBlendMode: 'multiply',
                    cursor: eraserMode ? 'pointer' : 'default',
                  }}
                />
              ));
            })}
          </div>

          <div
            ref={textLayerRef}
            className="textLayer"
            style={{
              zIndex: eraserMode ? 1 : 3,
              userSelect: eraserMode ? 'none' : 'text',
            }}
          />
        </div>
      </div>
    </section>
  );
}