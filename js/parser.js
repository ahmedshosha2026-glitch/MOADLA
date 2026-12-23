// Word Challenge — Smart Bilingual (EN <-> AR) Text & Table Parser
import { normalizeEn } from './db.js';

const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;
const ENGLISH_RE = /[A-Za-z]/;

// Common header/noise words to skip when found alone
const NOISE_EXACT = new Set([
  'page', 'unit', 'lesson', 'chapter', 'vocabulary', 'vocab', 'words', 'word',
  'meaning', 'meanings', 'translation', 'arabic', 'english', 'table', 'list',
  'part', 'speech', 'noun', 'verb', 'adj', 'adv', 'prep', 'pron', 'conj',
  'name', 'date', 'class', 'grade', 'term', 'sheet', 'review', 'notes', 'note',
  'example', 'examples', 'definition', 'synonyms', 'antonyms', 'http', 'https', 'www'
]);

function cleanLine(line) {
  return String(line || '')
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '') // strip bidi controls
    .replace(/^\s*(?:\d+[.)\-:\]]+|[•●◦▪■□◆◇★☆✓✔→←–—\-*]+)\s*/g, '') // strip bullets/numbering
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanEnglish(en) {
  let s = String(en || '')
    .replace(/^[|,:;\-–—=.•*()\[\]{}"'`]+/, '')
    .replace(/[|,:;\-–—=.•*()\[\]{}"'`]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  // Remove trailing POS tags like "(v)" or "n." if glued on
  s = s.replace(/\s+(?:\([a-z]{1,4}\)|[nva]\.)$/i, '').trim();
  return s;
}

function cleanArabic(ar) {
  return String(ar || '')
    .replace(/^[|,:;\-–—=.•*()\[\]{}"'`/]+/, '')
    .replace(/[|,:;\-–—=.•*()\[\]{}"'`/]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isValidEnglishCandidate(en) {
  if (!en) return false;
  if (en.length < 2 || en.length > 48) return false;
  if (!ENGLISH_RE.test(en)) return false;
  // Avoid long full English sentences (more than 4 words)
  const words = en.split(/\s+/);
  if (words.length > 4) return false;
  // Must contain mostly letters, spaces, hyphens, apostrophes
  const lettersCount = (en.match(/[A-Za-z]/g) || []).length;
  if (lettersCount / en.length < 0.65) return false;
  if (NOISE_EXACT.has(en.toLowerCase())) return false;
  return true;
}

/**
 * Splits a single line containing both English and Arabic into { en, ar }.
 */
function extractPairFromLine(rawLine) {
  const line = cleanLine(rawLine);
  if (!line || line.length < 2) return null;

  // Skip pure numbers or page markers
  if (/^(?:page|ص|صفحة)?\s*\d+\s*(?:[/\-of]+\s*\d+)?$/i.test(line)) return null;

  const hasAr = ARABIC_RE.test(line);
  const hasEn = ENGLISH_RE.test(line);

  if (hasEn && hasAr) {
    // Try explicit separators first
    const sepMatch = line.split(/\s*(?:\t|\||:|;|=|—|–|\s-\s|->|=>|←|→)\s*/);
    if (sepMatch.length >= 2) {
      const enParts = [];
      const arParts = [];
      for (const part of sepMatch) {
        const p = part.trim();
        if (!p) continue;
        if (ARABIC_RE.test(p) && !ENGLISH_RE.test(p)) arParts.push(p);
        else if (ENGLISH_RE.test(p) && !ARABIC_RE.test(p)) enParts.push(p);
        else if (ARABIC_RE.test(p) && ENGLISH_RE.test(p)) {
          // Mixed token — extract runs
          const enRun = (p.match(/[A-Za-z][A-Za-z'\-\s]*/g) || []).join(' ').trim();
          const arRun = (p.match(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF][\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\s،؛؟\-/]*/g) || []).join(' ').trim();
          if (enRun) enParts.push(enRun);
          if (arRun) arParts.push(arRun);
        }
      }
      const en = cleanEnglish(enParts[0] || '');
      const ar = cleanArabic(arParts.join(' / '));
      if (isValidEnglishCandidate(en)) {
        return { en, ar };
      }
    }

    // Fallback: split contiguous English script and Arabic script
    const enMatch = line.match(/[A-Za-z][A-Za-z'\- ]{0,42}[A-Za-z]|[A-Za-z]{2,}/);
    const arMatches = line.match(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF][\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\s،؛؟\-/]*/g);
    if (enMatch && arMatches) {
      const en = cleanEnglish(enMatch[0]);
      const ar = cleanArabic(arMatches.join(' ').trim());
      if (isValidEnglishCandidate(en)) {
        return { en, ar };
      }
    }
    return null;
  }

  // English-only line: NEVER invent an Arabic translation!
  // Mark as incomplete so user can fill it in.
  if (hasEn && !hasAr) {
    // Handle English-only table with separator (take first valid term)
    const firstPart = line.split(/\t|\||:|;|=|—|–/)[0];
    const en = cleanEnglish(firstPart);
    if (isValidEnglishCandidate(en)) {
      return { en, ar: '' };
    }
  }

  return null;
}

/**
 * Parse raw extracted text into review items.
 * existingNormSet: Set of normalized English words already in library.
 */
export function parseExtractedText(rawText, existingNormSet = new Set()) {
  const lines = String(rawText || '').split(/\r?\n/);
  const items = [];
  const seenInBatch = new Set();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    // Support multiple pairs on one line separated by lots of spaces or "|"
    const pair = extractPairFromLine(line);
    if (!pair) continue;

    const norm = normalizeEn(pair.en);
    if (!norm) continue;

    const isDupExisting = existingNormSet.has(norm);
    const isDupBatch = seenInBatch.has(norm);
    seenInBatch.add(norm);

    const isDuplicate = isDupExisting || isDupBatch;
    const isIncomplete = !pair.ar || !pair.ar.trim();

    items.push({
      id: 'rev_' + i + '_' + Math.random().toString(36).slice(2, 7),
      en: pair.en,
      ar: pair.ar || '',
      selected: !isDuplicate,
      isDuplicate,
      isIncomplete
    });
  }

  return items;
}
