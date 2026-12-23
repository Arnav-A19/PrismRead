import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import * as pdfjsLib from 'pdfjs-dist';
import {
  Upload,
  Trash2,
  Volume2,
  VolumeX,
  Download,
  Sparkles,
  Plus,
  Send,
  ShieldAlert,
  PanelLeft,
  PanelRight,
  ChevronRight,
  ChevronDown,
  Folder,
  FolderOpen,
  Eraser,
} from 'lucide-react';
import { db, seedDefaultsIfEmpty, wipeAllLocalData, type Category, type Highlight } from './db';
import { parseUploadedFile } from './pdfParser';
import { exportDocumentFolderZip } from './exportFolder';
import { generateNextSummaryChunk, askAboutHighlights } from './aiPipeline';
import { playHighlightSound } from './sounds';
import { PdfPageView } from './PdfPageView';

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * Splits a page's text at every highlight boundary so overlapping highlights
 * with 2+ different colours render as a smooth horizontal CSS linear-gradient.
 * Clicking a highlight while eraserMode is active removes all highlights covering that span.
 */
function renderHighlightedPage(
  text: string,
  pageHighlights: Highlight[],
  colorMap: Map<string, Category>,
  eraserMode: boolean,
  onErase: (ids: string[]) => void
): ReactNode {
  if (!pageHighlights.length) return text;

  const valid = pageHighlights.filter(
    (h) => h.startOffset >= 0 && h.endOffset > h.startOffset && h.startOffset < text.length
  );
  if (!valid.length) return text;

  const points = new Set<number>([0, text.length]);
  for (const h of valid) {
    points.add(Math.max(0, Math.min(text.length, h.startOffset)));
    points.add(Math.max(0, Math.min(text.length, h.endOffset)));
  }

  const sortedPoints = Array.from(points).sort((a, b) => a - b);
  const nodes: ReactNode[] = [];

  for (let i = 0; i < sortedPoints.length - 1; i++) {
    const start = sortedPoints[i];
    const end = sortedPoints[i + 1];
    if (start >= end) continue;

    const covering = valid.filter((h) => h.startOffset <= start && h.endOffset >= end);
    const slice = text.slice(start, end);

    if (covering.length === 0) {
      nodes.push(slice);
      continue;
    }

    const uniqueColors = Array.from(
      new Set(covering.map((h) => colorMap.get(h.colorId)?.hexColor ?? '#facc15'))
    );

    const background =
      uniqueColors.length === 1
        ? `${uniqueColors[0]}66`
        : `linear-gradient(90deg, ${uniqueColors.map((c) => `${c}75`).join(', ')})`;

    nodes.push(
      <mark
        key={`${start}-${end}`}
        className="hl"
        style={{
          background,
          cursor: eraserMode ? 'pointer' : 'text',
        }}
        title={eraserMode ? 'Click to erase highlight' : undefined}
        onClick={
          eraserMode
            ? (e) => {
                e.stopPropagation();
                onErase(covering.map((h) => h.id));
              }
            : undefined
        }
      >
        {slice}
      </mark>
    );
  }

  return nodes;
}

export default function App() {
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [activeColorId, setActiveColorId] = useState<string>('cat-yellow');
  const [filterColorId, setFilterColorId] = useState<string>('all');
  const [soundOn, setSoundOn] = useState(true);
  const [leftOpen, setLeftOpen] = useState(() => window.innerWidth > 900);
  const [rightOpen, setRightOpen] = useState(() => window.innerWidth > 1100);
  const [eraserMode, setEraserMode] = useState(false);
  const [expandedDocs, setExpandedDocs] = useState<Record<string, boolean>>({});

  const [newCatName, setNewCatName] = useState('');
  const [newCatHex, setNewCatHex] = useState('#a78bfa');

  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [question, setQuestion] = useState('');
  const [aiAnswer, setAiAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const uploadRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    seedDefaultsIfEmpty().catch(() => {});
  }, []);

  const categories = useLiveQuery(() => db.categories.toArray(), []) ?? [];
  const documents = useLiveQuery(() => db.documents.orderBy('createdAt').reverse().toArray(), []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('main'), []);
  const allHighlights = useLiveQuery(() => db.highlights.toArray(), []) ?? [];

  useEffect(() => {
    if (settings?.geminiApiKey && !apiKeyDraft) {
      setApiKeyDraft(settings.geminiApiKey);
    }
  }, [settings?.geminiApiKey]);

  useEffect(() => {
    if (!activeDocId && documents.length > 0) {
      setActiveDocId(documents[0].id);
      setExpandedDocs((prev) => ({ ...prev, [documents[0].id]: true }));
    }
  }, [activeDocId, documents]);

  useEffect(() => {
    if (categories.length && !categories.some((c) => c.id === activeColorId)) {
      setActiveColorId(categories[0].id);
    }
  }, [categories, activeColorId]);

  const activeDoc = useMemo(
    () => documents.find((d) => d.id === activeDocId) ?? null,
    [documents, activeDocId]
  );

  // Load original PDF binary locally for rendering images, diagrams, and formulas
  useEffect(() => {
    let active = true;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;

    if (!activeDoc?.pdfData) {
      setPdfDoc(null);
      return;
    }

    loadingTask = pdfjsLib.getDocument({ data: activeDoc.pdfData.slice(0) });
    loadingTask.promise
      .then((doc) => {
        if (!active) return;
        setPdfDoc(doc);
      })
      .catch(() => {
        if (active) setPdfDoc(null);
      });

    return () => {
      active = false;
      loadingTask?.destroy();
    };
  }, [activeDoc?.id]);

  const colorMap = useMemo(() => {
    const m = new Map<string, Category>();
    for (const c of categories) m.set(c.id, c);
    return m;
  }, [categories]);

  const highlightsByDoc = useMemo(() => {
    const map = new Map<string, Highlight[]>();
    for (const h of allHighlights) {
      const list = map.get(h.docId);
      if (list) list.push(h);
      else map.set(h.docId, [h]);
    }
    return map;
  }, [allHighlights]);

  const highlights = useMemo(
    () => (activeDocId ? highlightsByDoc.get(activeDocId) ?? [] : []),
    [activeDocId, highlightsByDoc]
  );

  const highlightsByPage = useMemo(() => {
    const map = new Map<number, Highlight[]>();
    for (const h of highlights) {
      const list = map.get(h.pageNumber);
      if (list) list.push(h);
      else map.set(h.pageNumber, [h]);
    }
    return map;
  }, [highlights]);

  const visibleHighlights = useMemo(() => {
    const list = filterColorId === 'all' ? highlights : highlights.filter((h) => h.colorId === filterColorId);
    return [...list].sort((a, b) => a.pageNumber - b.pageNumber || a.startOffset - b.startOffset);
  }, [highlights, filterColorId]);

  async function handleFileUpload(file: File | undefined) {
    if (!file) return;
    setErrorMsg('');
    setStatusMsg('Parsing locally...');
    try {
      const parsed = await parseUploadedFile(file);
      const id = crypto.randomUUID();
      await db.documents.add({
        id,
        title: parsed.title,
        pages: parsed.pages,
        wordCount: parsed.wordCount,
        summary: '',
        summaryChunksDone: 0,
        summaryTotalChunks: 0,
        createdAt: Date.now(),
        pdfData: parsed.pdfData,
      });
      setActiveDocId(id);
      setExpandedDocs((prev) => ({ ...prev, [id]: true }));
      setFilterColorId('all');
      setStatusMsg(`Added "${parsed.title}" (${parsed.pages.length} pages).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to parse file.');
      setStatusMsg('');
    }
  }

  async function handleDeleteDoc(id: string) {
    await db.transaction('rw', [db.documents, db.highlights], async () => {
      await db.highlights.where('docId').equals(id).delete();
      await db.documents.delete(id);
    });
    if (activeDocId === id) setActiveDocId(null);
  }

  async function handleTextSelection(pageNumber: number, container: HTMLElement) {
    if (eraserMode) return;
    if (!activeDocId) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;

    const range = sel.getRangeAt(0);
    if (!container.contains(range.commonAncestorContainer)) return;

    const selectedText = sel.toString().trim();
    if (!selectedText) return;

    const preRange = range.cloneRange();
    preRange.selectNodeContents(container);
    preRange.setEnd(range.startContainer, range.startOffset);
    const startOffset = preRange.toString().length;
    const endOffset = startOffset + range.toString().length;

    if (endOffset <= startOffset) return;

    await db.highlights.add({
      id: crypto.randomUUID(),
      docId: activeDocId,
      pageNumber,
      startOffset,
      endOffset,
      colorId: activeColorId,
      text: selectedText,
      createdAt: Date.now(),
    });

    setExpandedDocs((prev) => ({ ...prev, [activeDocId]: true }));
    playHighlightSound(soundOn);
    sel.removeAllRanges();
  }

  async function handleAddCategory() {
    const name = newCatName.trim().slice(0, 40);
    if (!name || !HEX_RE.test(newCatHex) || categories.length >= 10) return;
    const id = `cat-${crypto.randomUUID().slice(0, 8)}`;
    await db.categories.add({ id, name, hexColor: newCatHex });
    setActiveColorId(id);
    setEraserMode(false);
    setNewCatName('');
  }

  async function handleSaveKey() {
    await db.settings.put({ id: 'main', geminiApiKey: apiKeyDraft.trim(), consentGiven: true });
    setStatusMsg('API key saved locally on this device.');
    setErrorMsg('');
  }

  async function handleSummarize() {
    const key = (settings?.geminiApiKey || apiKeyDraft).trim();
    if (!activeDoc) return;
    if (!key) {
      setErrorMsg('Enter and save your Gemini API key first.');
      return;
    }

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setBusy(true);
    setErrorMsg('');
    setStatusMsg('Summarizing next section...');
    try {
      await generateNextSummaryChunk(activeDoc, key, 1, ac.signal);
      setStatusMsg('Summary chunk saved locally.');
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setErrorMsg(err instanceof Error ? err.message : 'Summary failed.');
      }
      setStatusMsg('');
    } finally {
      setBusy(false);
    }
  }

  async function handleAsk() {
    const key = (settings?.geminiApiKey || apiKeyDraft).trim();
    if (!activeDoc || !question.trim()) return;
    if (!key) {
      setErrorMsg('Enter and save your Gemini API key first.');
      return;
    }

    const catName =
      filterColorId === 'all' ? 'All colours' : colorMap.get(filterColorId)?.name ?? 'Selected';

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setBusy(true);
    setErrorMsg('');
    setAiAnswer('');
    try {
      const answer = await askAboutHighlights(
        key,
        question.trim(),
        visibleHighlights,
        catName,
        activeDoc.summary,
        ac.signal
      );
      setAiAnswer(answer);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setErrorMsg(err instanceof Error ? err.message : 'Request failed.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleExportFolder() {
    if (!activeDoc) return;
    setErrorMsg('');
    setStatusMsg('Building folder (.zip)...');
    try {
      await exportDocumentFolderZip(activeDoc, highlights, categories);
      setStatusMsg(`Exported "${activeDoc.title}.zip" with highlighted PDF & notes.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export failed.');
      setStatusMsg('');
    }
  }

  async function handleWipe() {
    if (!window.confirm('Delete ALL documents, highlights, categories, and your API key from this device?')) return;
    await wipeAllLocalData();
    setActiveDocId(null);
    setPdfDoc(null);
    setApiKeyDraft('');
    setAiAnswer('');
    setStatusMsg('All local data wiped.');
  }

  return (
    <div className={`app-shell ${leftOpen ? '' : 'left-closed'} ${rightOpen ? '' : 'right-closed'}`}>
      {/* Left Sidebar: File Folders -> Colour Subfolders */}
      <aside className="prism-sidebar">
        <div className="brand">
          <span>PrismRead</span>
          <button
            className="icon-btn"
            title={soundOn ? 'Mute highlight sound' : 'Enable highlight sound'}
            onClick={() => setSoundOn((v) => !v)}
          >
            {soundOn ? <Volume2 size={17} /> : <VolumeX size={17} />}
          </button>
        </div>

        <div className="col">
          <input
            ref={uploadRef}
            type="file"
            accept=".pdf,.txt,application/pdf,text/plain"
            hidden
            onChange={(e) => {
              handleFileUpload(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <button className="btn btn-primary" onClick={() => uploadRef.current?.click()}>
            <Upload size={15} /> Upload PDF / TXT
          </button>
          <span className="muted">100% local parsing. Nothing leaves your device unless you use AI.</span>
        </div>

        <div>
          <div className="section-label">Library Folders ({documents.length})</div>
          <div className="col" style={{ gap: 6 }}>
            {documents.map((d) => {
              const docHighlights = highlightsByDoc.get(d.id) ?? [];
              const isExpanded = !!expandedDocs[d.id];
              const isActive = d.id === activeDocId;

              const colorCounts = new Map<string, number>();
              for (const h of docHighlights) {
                colorCounts.set(h.colorId, (colorCounts.get(h.colorId) ?? 0) + 1);
              }

              return (
                <div key={d.id}>
                  <div
                    className={`doc-item ${isActive ? 'active' : ''}`}
                    onClick={() => {
                      setActiveDocId(d.id);
                      setFilterColorId('all');
                      setExpandedDocs((prev) => ({ ...prev, [d.id]: true }));
                    }}
                  >
                    <button
                      className="icon-btn"
                      style={{ padding: 2 }}
                      title={isExpanded ? 'Collapse folder' : 'Expand folder'}
                      onClick={(e) => {
                        e.stopPropagation();
                        setExpandedDocs((prev) => ({ ...prev, [d.id]: !isExpanded }));
                      }}
                    >
                      {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </button>
                    {isExpanded ? <FolderOpen size={14} /> : <Folder size={14} />}
                    <span className="doc-title" title={d.title}>{d.title}</span>
                    <button
                      className="icon-btn"
                      title="Delete document"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteDoc(d.id);
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="subfolder-list">
                      <button
                        className={`subfolder-item ${isActive && filterColorId === 'all' ? 'active' : ''}`}
                        onClick={() => {
                          setActiveDocId(d.id);
                          setFilterColorId('all');
                        }}
                      >
                        <span>All highlights</span>
                        <span>{docHighlights.length}</span>
                      </button>
                      {categories.map((c) => {
                        const count = colorCounts.get(c.id) ?? 0;
                        if (count === 0) return null;
                        return (
                          <button
                            key={c.id}
                            className={`subfolder-item ${isActive && filterColorId === c.id ? 'active' : ''}`}
                            onClick={() => {
                              setActiveDocId(d.id);
                              setFilterColorId(c.id);
                              setRightOpen(true);
                            }}
                          >
                            <span className="row" style={{ gap: 6, minWidth: 0 }}>
                              <span className="swatch" style={{ backgroundColor: c.hexColor, width: 9, height: 9 }} />
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {c.name}
                              </span>
                            </span>
                            <span>{count}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
            {documents.length === 0 && <span className="muted">No documents yet.</span>}
          </div>
        </div>

        <div style={{ marginTop: 'auto' }} className="col">
          <div className="section-label">Export & Data</div>
          <button
            className="btn btn-primary"
            disabled={!activeDoc}
            onClick={handleExportFolder}
          >
            <Download size={14} /> Export Folder (.zip)
          </button>
          <button className="btn btn-danger" onClick={handleWipe}>
            <ShieldAlert size={14} /> Wipe Local Data
          </button>
        </div>
      </aside>

      {/* Center: Reader & Highlighter Bar */}
      <main className="reader-area">
        <div className="reader-toolbar">
          <div className="toolbar-group">
            <button
              className="icon-btn"
              title={leftOpen ? 'Hide library sidebar' : 'Show library sidebar'}
              onClick={() => setLeftOpen((v) => !v)}
            >
              <PanelLeft size={18} />
            </button>
            {categories.map((c) => (
              <button
                key={c.id}
                className={`chip ${!eraserMode && activeColorId === c.id ? 'active' : ''}`}
                onClick={() => {
                  setActiveColorId(c.id);
                  setEraserMode(false);
                }}
              >
                <span className="swatch" style={{ backgroundColor: c.hexColor }} />
                {c.name}
              </button>
            ))}
            <button
              className={`chip ${eraserMode ? 'active' : ''}`}
              onClick={() => setEraserMode((v) => !v)}
              title="Click highlighted text to erase it"
            >
              <Eraser size={13} /> Eraser
            </button>
          </div>

          <div className="toolbar-group">
            {categories.length < 10 && (
              <>
                <input
                  type="color"
                  value={newCatHex}
                  onChange={(e) => setNewCatHex(e.target.value)}
                  title="Pick colour"
                  style={{ width: 28, height: 28, padding: 0, border: 'none', background: 'none', cursor: 'pointer' }}
                />
                <input
                  className="input"
                  style={{ width: 120 }}
                  placeholder="New colour..."
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleAddCategory()}
                />
                <button className="btn" onClick={handleAddCategory} title="Add colour category">
                  <Plus size={14} />
                </button>
              </>
            )}
            <button
              className="icon-btn"
              title={rightOpen ? 'Hide AI & highlights panel' : 'Show AI & highlights panel'}
              onClick={() => setRightOpen((v) => !v)}
            >
              <PanelRight size={18} />
            </button>
          </div>
        </div>

        <div className="reader-scroll">
          {activeDoc ? (
            <article className="paper">
              <h1 style={{ marginTop: 0, fontSize: 24, letterSpacing: '-0.02em' }}>{activeDoc.title}</h1>
              <div className="muted" style={{ marginBottom: 28 }}>
                {activeDoc.pages.length} pages · {activeDoc.wordCount.toLocaleString()} words — select any text to highlight
                {eraserMode ? ' · Eraser active (click any highlight to remove)' : ''}
              </div>

              {activeDoc.pages.map((pageText, idx) => {
                const pageNum = idx + 1;
                if (pdfDoc) {
                  return (
                    <PdfPageView
                      key={`${activeDoc.id}-${pageNum}`}
                      pdfDoc={pdfDoc}
                      pageNumber={pageNum}
                      highlights={highlightsByPage.get(pageNum) ?? []}
                      colorMap={colorMap}
                      eraserMode={eraserMode}
                      onErase={(ids) => db.highlights.bulkDelete(ids)}
                      onAddHighlight={async (pn, text, rects) => {
                        await db.highlights.add({
                          id: crypto.randomUUID(),
                          docId: activeDoc.id,
                          pageNumber: pn,
                          startOffset: 0,
                          endOffset: text.length,
                          colorId: activeColorId,
                          text,
                          rects,
                          createdAt: Date.now(),
                        });
                        setExpandedDocs((prev) => ({ ...prev, [activeDoc.id]: true }));
                        playHighlightSound(soundOn);
                      }}
                    />
                  );
                }
                return (
                  <section key={pageNum} className="paper-page">
                    <div className="page-tag">Page {pageNum}</div>
                    <div
                      className="page-text"
                      onMouseUp={(e) => handleTextSelection(pageNum, e.currentTarget)}
                    >
                      {renderHighlightedPage(
                        pageText,
                        highlightsByPage.get(pageNum) ?? [],
                        colorMap,
                        eraserMode,
                        (ids) => db.highlights.bulkDelete(ids)
                      )}
                    </div>
                  </section>
                );
              })}
            </article>
          ) : (
            <div className="empty-state">
              <h2>Welcome to PrismRead</h2>
              <p>Upload a PDF or TXT file from the left sidebar to start reading and colour-coding locally.</p>
            </div>
          )}
        </div>
      </main>

      {/* Right Panel: Highlights & Local BYOK AI */}
      <aside className="right-panel">
        <div className="col">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div className="section-label" style={{ margin: 0 }}>
              Gemini API Key (Local Only)
            </div>
            <a
              href="https://aistudio.google.com/apikey"
              target="_blank"
              rel="noopener noreferrer"
              className="muted"
              style={{ textDecoration: 'underline', fontWeight: 500 }}
            >
              Get free key →
            </a>
          </div>
          <div className="row">
            <input
              type="password"
              autoComplete="off"
              className="input"
              placeholder="Paste AIza... key here"
              value={apiKeyDraft}
              onChange={(e) => setApiKeyDraft(e.target.value)}
            />
            <button className="btn" onClick={handleSaveKey}>Save</button>
          </div>
          {statusMsg && <span className="muted">{statusMsg}</span>}
          {errorMsg && <span className="error-text">{errorMsg}</span>}
        </div>

        <div className="col">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="section-label" style={{ margin: 0 }}>
              Summary {activeDoc && activeDoc.summaryTotalChunks > 0 ? `(${activeDoc.summaryChunksDone}/${activeDoc.summaryTotalChunks})` : ''}
            </span>
            <button
              className="btn"
              disabled={!activeDoc || busy || (activeDoc.summaryTotalChunks > 0 && activeDoc.summaryChunksDone >= activeDoc.summaryTotalChunks)}
              onClick={handleSummarize}
            >
              <Sparkles size={13} /> {activeDoc?.summary ? 'Next chunk' : 'Summarize'}
            </button>
          </div>
          {activeDoc?.summary ? (
            <div className="card-box">{activeDoc.summary}</div>
          ) : (
            <span className="muted">Generates chunk-by-chunk and saves right on your device.</span>
          )}
        </div>

        <div className="col">
          <div className="section-label">Ask About Highlights</div>
          <select
            className="select"
            value={filterColorId}
            onChange={(e) => setFilterColorId(e.target.value)}
          >
            <option value="all">All colours ({highlights.length})</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({highlights.filter((h) => h.colorId === c.id).length})
              </option>
            ))}
          </select>
          <textarea
            className="textarea"
            placeholder="Ask a question about these highlights..."
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <button
            className="btn btn-primary"
            disabled={!activeDoc || busy || !question.trim()}
            onClick={handleAsk}
          >
            <Send size={13} /> {busy ? 'Thinking...' : 'Ask Gemini'}
          </button>
          {aiAnswer && <div className="card-box">{aiAnswer}</div>}
        </div>

        <div className="col">
          <div className="section-label">Highlights ({visibleHighlights.length})</div>
          {visibleHighlights.map((h) => {
            const cat = colorMap.get(h.colorId);
            return (
              <div
                key={h.id}
                className="hl-card"
                style={{ borderLeftColor: cat?.hexColor ?? '#facc15' }}
              >
                <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
                  <span className="muted">p.{h.pageNumber} · {cat?.name ?? 'Note'}</span>
                  <button
                    className="icon-btn"
                    title="Remove highlight"
                    onClick={() => db.highlights.delete(h.id)}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
                <div>{h.text}</div>
              </div>
            );
          })}
          {visibleHighlights.length === 0 && (
            <span className="muted">Select text in the reader to add highlights.</span>
          )}
        </div>
      </aside>
    </div>
  );
}