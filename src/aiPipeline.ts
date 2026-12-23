import { db, type DocumentRecord, type Highlight } from './db';

const MODEL_CANDIDATES = [
  'gemini-helium',
  'gemini-3.5-flash-lite',
];

const PER_MODEL_TIMEOUT_MS = 12000;
const MAX_CHUNK_CHARS = 24000;

async function callGemini(apiKey: string, prompt: string, signal?: AbortSignal): Promise<string> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    throw new Error('Missing Gemini API key.');
  }

  let lastError = 'All Gemini models are currently unavailable. Please try again in a moment.';

  for (const model of MODEL_CANDIDATES) {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), PER_MODEL_TIMEOUT_MS);

    const onExternalAbort = () => controller.abort();
    signal?.addEventListener('abort', onExternalAbort);

    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const res = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cleanKey,
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (typeof text === 'string' && text.trim()) {
          return text.trim();
        }
        lastError = `Empty response from ${model}.`;
        continue;
      }

      const err = await res.json().catch(() => ({}));
      const msg = (err as { error?: { message?: string } })?.error?.message || `HTTP ${res.status}`;

      // Automatically fall back on high demand, rate limits, or unavailable models
      if (res.status === 503 || res.status === 429 || res.status === 404) {
        lastError = `${model}: ${msg}`;
        continue;
      }

      // Hard errors (e.g., invalid API key 400/403) fail immediately
      throw new Error(msg);
    } catch (err) {
      if (signal?.aborted) {
        throw err;
      }
      if ((err as Error).name === 'AbortError') {
        lastError = `${model} timed out. Trying fallback...`;
        continue;
      }
      throw err;
    } finally {
      window.clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  throw new Error(lastError);
}

/**
 * Groups pages dynamically so no chunk exceeds MAX_CHUNK_CHARS
 * and no text is ever silently truncated.
 */
function buildChunks(pages: string[]): { startPage: number; endPage: number; text: string }[] {
  const chunks: { startPage: number; endPage: number; text: string }[] = [];
  let buffer = '';
  let startPage = 1;

  for (let i = 0; i < pages.length; i++) {
    const pageText = pages[i];
    if (buffer && buffer.length + pageText.length > MAX_CHUNK_CHARS) {
      chunks.push({ startPage, endPage: i, text: buffer });
      buffer = pageText;
      startPage = i + 1;
    } else {
      buffer = buffer ? `${buffer}\n\n${pageText}` : pageText;
    }
  }
  if (buffer) {
    chunks.push({ startPage, endPage: pages.length, text: buffer });
  }
  return chunks;
}

export async function generateNextSummaryChunk(
  doc: DocumentRecord,
  apiKey: string,
  chunksPerRun = 1,
  signal?: AbortSignal
): Promise<DocumentRecord> {
  const chunks = buildChunks(doc.pages);
  const totalChunks = chunks.length;

  let summary = doc.summary || '';
  let done = doc.summaryChunksDone || 0;
  const target = Math.min(totalChunks, done + chunksPerRun);

  while (done < target) {
    const chunk = chunks[done];
    const wordCount = chunk.text.trim().split(/\s+/).filter(Boolean).length;
    const minWords = Math.max(20, Math.round(wordCount / 6));
    const maxWords = Math.max(30, Math.round(wordCount / 4));

    const prompt = summary
      ? `Summarize ONLY the new section below (pages ${chunk.startPage}-${chunk.endPage}) in ${minWords}–${maxWords} words (about 1/5 of its ${wordCount} words), using tight plain-text bullets.\n\nNew section:\n${chunk.text}`
      : `Summarize this section (pages ${chunk.startPage}-${chunk.endPage}) in ${minWords}–${maxWords} words (about 1/5 of its ${wordCount} words), using tight plain-text bullets.\n\nSection:\n${chunk.text}`;

    const addition = await callGemini(apiKey, prompt, signal);
    summary = summary
      ? `${summary}\n\n— Pages ${chunk.startPage}–${chunk.endPage} —\n${addition}`
      : `— Pages ${chunk.startPage}–${chunk.endPage} —\n${addition}`;
    done += 1;

    await db.documents.update(doc.id, {
      summary,
      summaryChunksDone: done,
      summaryTotalChunks: totalChunks,
    });
  }

  return {
    ...doc,
    summary,
    summaryChunksDone: done,
    summaryTotalChunks: totalChunks,
  };
}

export async function askAboutHighlights(
  apiKey: string,
  question: string,
  highlights: Highlight[],
  categoryName: string,
  docSummary?: string,
  signal?: AbortSignal
): Promise<string> {
  const context = highlights
    .map((h, i) => `[${i + 1}] (p.${h.pageNumber}) "${h.text}"`)
    .join('\n');

  const prompt = [
    `Answer the user's question using ONLY the ${categoryName} highlights below${docSummary ? ' and the brief summary if needed' : ''}. Quote page numbers like (p.3).`,
    docSummary ? `\nSummary:\n${docSummary.slice(0, 2500)}` : '',
    `\nHighlights (${categoryName}):\n${context || '(none)'}`,
    `\nQuestion: ${question}`,
  ]
    .filter(Boolean)
    .join('\n');

  return callGemini(apiKey, prompt, signal);
}