// Word Challenge — IndexedDB Storage + LocalStorage Settings + JSON/CSV Backup

const DB_NAME = 'word_challenge_db';
const DB_VERSION = 1;
const SETTINGS_KEY = 'wc_settings_v1';

export const DEFAULT_SETTINGS = {
  lang: 'ar',
  theme: 'dark',
  dailyGoal: 30,
  ttsLang: 'en-US',
  reminderEnabled: false,
  reminderTime: '19:00',
  lastReminderDate: null
};

export const DEFAULT_META = {
  id: 'profile',
  xp: 0,
  streak: 0,
  lastStudyDate: null,
  totalCorrect: 0,
  totalWrong: 0,
  importsCount: 0,
  gamesPlayed: 0,
  perfectGames: 0,
  unlockedAchievements: []
};

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw ? { ...DEFAULT_SETTINGS, ...JSON.parse(raw) } : { ...DEFAULT_SETTINGS };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function normalizeEn(str = '') {
  return String(str).trim().replace(/\s+/g, ' ').toLowerCase();
}

export function todayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function makeId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'w_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

export function createWordRecord({ en, ar = '', example = '', note = '', group = 'General' }) {
  const now = Date.now();
  const cleanEn = String(en || '').trim().replace(/\s+/g, ' ');
  const cleanAr = String(ar || '').trim().replace(/\s+/g, ' ');
  return {
    id: makeId(),
    en: cleanEn,
    enNorm: normalizeEn(cleanEn),
    ar: cleanAr,
    example: String(example || '').trim(),
    note: String(note || '').trim(),
    group: String(group || 'General').trim() || 'General',
    createdAt: now,
    updatedAt: now,
    // Spaced Repetition fields
    reps: 0,
    interval: 0, // days
    ease: 2.5,
    lapses: 0,
    correctCount: 0,
    wrongCount: 0,
    hard: false,
    nextReview: now,
    lastReviewed: null
  };
}

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('words')) {
        const ws = db.createObjectStore('words', { keyPath: 'id' });
        ws.createIndex('enNorm', 'enNorm', { unique: false });
        ws.createIndex('group', 'group', { unique: false });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('dailyLogs')) {
        db.createObjectStore('dailyLogs', { keyPath: 'date' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function tx(storeName, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const store = transaction.objectStore(storeName);
    let result;
    try {
      result = fn(store);
    } catch (err) {
      reject(err);
      return;
    }
    transaction.oncomplete = () => resolve(result && result.result !== undefined ? result.result : result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function getAllWords() {
  return (await tx('words', 'readonly', (s) => s.getAll())) || [];
}

export async function putWord(word) {
  word.updatedAt = Date.now();
  word.enNorm = normalizeEn(word.en);
  await tx('words', 'readwrite', (s) => s.put(word));
  return word;
}

export async function putManyWords(words) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('words', 'readwrite');
    const store = transaction.objectStore('words');
    for (const w of words) {
      w.enNorm = normalizeEn(w.en);
      w.updatedAt = Date.now();
      store.put(w);
    }
    transaction.oncomplete = () => resolve(words.length);
    transaction.onerror = () => reject(transaction.error);
  });
}

export async function deleteWord(id) {
  await tx('words', 'readwrite', (s) => s.delete(id));
}

export async function getMeta() {
  const data = await tx('meta', 'readonly', (s) => s.get('profile'));
  return data ? { ...DEFAULT_META, ...data } : { ...DEFAULT_META };
}

export async function saveMeta(meta) {
  meta.id = 'profile';
  await tx('meta', 'readwrite', (s) => s.put(meta));
  return meta;
}

export async function getAllDailyLogs() {
  return (await tx('dailyLogs', 'readonly', (s) => s.getAll())) || [];
}

export async function incrementDailyLog(dateStr, { correct = 0, wrong = 0, xp = 0 }) {
  const existing = (await tx('dailyLogs', 'readonly', (s) => s.get(dateStr))) || {
    date: dateStr,
    reviewed: 0,
    correct: 0,
    wrong: 0,
    xp: 0
  };
  existing.reviewed += correct + wrong;
  existing.correct += correct;
  existing.wrong += wrong;
  existing.xp += xp;
  await tx('dailyLogs', 'readwrite', (s) => s.put(existing));
  return existing;
}

export async function clearAllData() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['words', 'meta', 'dailyLogs'], 'readwrite');
    transaction.objectStore('words').clear();
    transaction.objectStore('meta').clear();
    transaction.objectStore('dailyLogs').clear();
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

// Export helpers
export function buildBackupJSON(words, meta, dailyLogs, settings) {
  return JSON.stringify(
    {
      app: 'Word Challenge',
      version: 1,
      exportedAt: new Date().toISOString(),
      settings,
      meta,
      dailyLogs,
      words
    },
    null,
    2
  );
}

function escapeCsvCell(val) {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function buildCSV(words) {
  const header = ['English', 'Arabic', 'Example', 'Note', 'Group', 'Reps', 'Hard', 'Correct', 'Wrong'].join(',');
  const rows = words.map((w) =>
    [w.en, w.ar, w.example, w.note, w.group, w.reps, w.hard ? 'yes' : 'no', w.correctCount, w.wrongCount]
      .map(escapeCsvCell)
      .join(',')
  );
  // UTF-8 BOM ensures Arabic opens properly in Excel
  return '\uFEFF' + [header, ...rows].join('\r\n');
}

export function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

export function parseCSVWords(text) {
  const clean = text.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const firstCols = parseCsvLine(lines[0]).map((c) => c.toLowerCase());
  const hasHeader = firstCols.some((c) => c === 'english' || c === 'word' || c === 'en');
  const startIdx = hasHeader ? 1 : 0;

  const words = [];
  for (let i = startIdx; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    if (!cols[0]) continue;
    words.push(
      createWordRecord({
        en: cols[0],
        ar: cols[1] || '',
        example: cols[2] || '',
        note: cols[3] || '',
        group: cols[4] || 'Imported'
      })
    );
  }
  return words;
}

export const SAMPLE_WORDS = [
  { en: 'Improve', ar: 'يُحسّن', example: 'Practice helps you improve every day.', group: 'Starter Pack' },
  { en: 'Increase', ar: 'يزيد', example: 'Reading can increase your vocabulary.', group: 'Starter Pack' },
  { en: 'Environment', ar: 'البيئة', example: 'We must protect our environment.', group: 'Starter Pack' },
  { en: 'Knowledge', ar: 'المعرفة', example: 'Knowledge is power.', group: 'Starter Pack' },
  { en: 'Challenge', ar: 'تحدي', example: 'Learning a new language is a fun challenge.', group: 'Starter Pack' },
  { en: 'Achieve', ar: 'يُحقّق', example: 'You can achieve your goals with focus.', group: 'Starter Pack' },
  { en: 'Opportunity', ar: 'فرصة', example: 'Every mistake is an opportunity to learn.', group: 'Starter Pack' },
  { en: 'Confidence', ar: 'الثقة', example: 'Speaking aloud builds confidence.', group: 'Starter Pack' },
  { en: 'Solution', ar: 'حل', example: 'We found a simple solution to the problem.', group: 'Starter Pack' },
  { en: 'Community', ar: 'المجتمع', example: 'Technology connects our community.', group: 'Starter Pack' },
  { en: 'Discover', ar: 'يكتشف', example: 'Travel helps us discover new cultures.', group: 'Starter Pack' },
  { en: 'Remember', ar: 'يتذكّر', example: 'Spaced review helps you remember words longer.', group: 'Starter Pack' }
];
