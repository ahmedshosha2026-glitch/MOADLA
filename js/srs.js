// Word Challenge — Spaced Repetition (SM-2 inspired), XP, Levels & Achievements
import { todayKey } from './db.js';

const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_INTERVAL_DAYS = 90; // Guarantee every word returns for review even with 10,000+ words

export function getWordStatus(word) {
  if (!word.ar || !word.ar.trim()) return 'incomplete';
  if (word.hard) return 'hard';
  if ((word.reps || 0) >= 3 && (word.interval || 0) >= 7) return 'mastered';
  if ((word.reps || 0) === 0 && (word.correctCount || 0) === 0 && (word.wrongCount || 0) === 0) return 'new';
  return 'learning';
}

export function isWordDue(word, now = Date.now()) {
  if (!word.ar || !word.ar.trim()) return false;
  return (word.nextReview || 0) <= now;
}

/**
 * Rate a word review:
 * quality: 'again' | 'hard' | 'easy'
 */
export function applyReviewResult(word, quality) {
  const now = Date.now();
  const w = { ...word };
  w.ease = typeof w.ease === 'number' ? w.ease : 2.5;
  w.reps = w.reps || 0;
  w.interval = w.interval || 0;
  w.lapses = w.lapses || 0;
  w.correctCount = w.correctCount || 0;
  w.wrongCount = w.wrongCount || 0;

  if (quality === 'again') {
    w.wrongCount += 1;
    w.lapses += 1;
    w.reps = 0;
    w.interval = 0;
    w.ease = Math.max(1.3, w.ease - 0.2);
    w.nextReview = now + 10 * 60 * 1000; // 10 minutes
    if (w.lapses >= 2 || w.wrongCount >= 2) {
      w.hard = true;
    }
  } else if (quality === 'hard') {
    w.correctCount += 1;
    w.reps = Math.max(1, w.reps + 1);
    w.ease = Math.max(1.3, w.ease - 0.08);
    if (w.reps === 1) w.interval = 1;
    else if (w.reps === 2) w.interval = 2;
    else w.interval = Math.min(MAX_INTERVAL_DAYS, Math.max(2, Math.round(w.interval * 1.25)));
    w.nextReview = now + w.interval * DAY_MS;
  } else {
    // easy
    w.correctCount += 1;
    w.reps += 1;
    w.ease = Math.min(3.0, w.ease + 0.12);
    if (w.reps === 1) w.interval = 1;
    else if (w.reps === 2) w.interval = 4;
    else if (w.reps === 3) w.interval = 7;
    else w.interval = Math.min(MAX_INTERVAL_DAYS, Math.max(7, Math.round(w.interval * w.ease)));
    w.nextReview = now + w.interval * DAY_MS;
    if (w.reps >= 2 && w.hard) w.hard = false;
  }

  w.lastReviewed = now;
  w.updatedAt = now;
  return w;
}

export function formatNextReview(word, lang = 'ar') {
  if (!word.ar || !word.ar.trim()) return '—';
  const diff = (word.nextReview || 0) - Date.now();
  if (diff <= 0) return lang === 'ar' ? 'الآن' : 'Now';
  const mins = Math.ceil(diff / 60000);
  if (mins < 60) return lang === 'ar' ? `${mins} د` : `${mins}m`;
  const hrs = Math.ceil(mins / 60);
  if (hrs < 24) return lang === 'ar' ? `${hrs} س` : `${hrs}h`;
  const days = Math.ceil(hrs / 24);
  return lang === 'ar' ? `${days} يوم` : `${days}d`;
}

/**
 * Smart Daily Mix:
 * Automatically combines OLD (hard / overdue / least-recently reviewed) and NEW words
 * so that even with 10,000+ words, the user never has to pick word types and every word rotates back.
 */
export function buildDailyReviewQueue(words, limit = 30, now = Date.now()) {
  const complete = words.filter((w) => w.ar && w.ar.trim().length > 0);
  if (!complete.length) return [];

  const target = Math.max(1, Number(limit) || 30);

  const hardWords = complete
    .filter((w) => w.hard)
    .sort((a, b) => (a.lastReviewed || 0) - (b.lastReviewed || 0));

  const overdueOld = complete
    .filter((w) => !w.hard && (w.lastReviewed || 0) > 0 && (w.nextReview || 0) <= now)
    .sort((a, b) => (a.nextReview || 0) - (b.nextReview || 0));

  const newWords = complete
    .filter((w) => !w.hard && !(w.lastReviewed > 0))
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  // Aim for ~70% old/hard/overdue + ~30% new, then backfill from whichever bucket has remaining words
  const pickedIds = new Set();
  const result = [];
  const pushUnique = (list, maxCount) => {
    let added = 0;
    for (const w of list) {
      if (result.length >= target || added >= maxCount) break;
      if (pickedIds.has(w.id)) continue;
      pickedIds.add(w.id);
      result.push(w);
      added++;
    }
  };

  const oldShare = Math.ceil(target * 0.7);
  const newShare = target - oldShare;

  pushUnique(hardWords, Math.ceil(oldShare * 0.4));
  pushUnique(overdueOld, oldShare - result.length);
  pushUnique(newWords, newShare);

  // Backfill if one bucket was smaller than its share
  pushUnique(hardWords, target);
  pushUnique(overdueOld, target);
  pushUnique(newWords, target);

  // If everything is caught up, rotate through least-recently reviewed words
  if (result.length < target) {
    const oldestSeen = [...complete].sort((a, b) => (a.lastReviewed || 0) - (b.lastReviewed || 0));
    pushUnique(oldestSeen, target);
  }

  return result;
}

/**
 * Weekly Review: words added or reviewed in the last 7 days (hard & least-reviewed first).
 */
export function buildPeriodReviewQueue(words, days = 7, limit = 50, now = Date.now()) {
  const complete = words.filter((w) => w.ar && w.ar.trim().length > 0);
  const cutoff = now - days * DAY_MS;

  const inPeriod = complete.filter((w) => (w.createdAt || 0) >= cutoff || (w.lastReviewed || 0) >= cutoff);
  const source = inPeriod.length ? inPeriod : complete;

  return [...source]
    .sort((a, b) => {
      if (Boolean(b.hard) !== Boolean(a.hard)) return b.hard ? 1 : -1;
      return (a.lastReviewed || 0) - (b.lastReviewed || 0);
    })
    .slice(0, Math.max(1, limit));
}

export function getPeriodWordCount(words, days = 7, now = Date.now()) {
  const cutoff = now - days * DAY_MS;
  return words.filter(
    (w) => w.ar && w.ar.trim().length > 0 && ((w.createdAt || 0) >= cutoff || (w.lastReviewed || 0) >= cutoff)
  ).length;
}

// Level & XP progression
export function getLevelInfo(xp = 0) {
  let level = 1;
  let remaining = Math.max(0, Math.floor(xp));
  let needed = 100;
  while (remaining >= needed) {
    remaining -= needed;
    level += 1;
    needed = Math.round(100 + (level - 1) * 45);
  }
  return {
    level,
    xpIntoLevel: remaining,
    xpForNext: needed,
    pct: Math.min(100, Math.round((remaining / needed) * 100))
  };
}

export function updateStreak(meta) {
  const today = todayKey();
  const yesterdayDate = new Date();
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterday = todayKey(yesterdayDate);

  if (meta.lastStudyDate === today) {
    return meta;
  }
  if (meta.lastStudyDate === yesterday) {
    meta.streak = (meta.streak || 0) + 1;
  } else {
    meta.streak = 1;
  }
  meta.lastStudyDate = today;
  return meta;
}

export const ACHIEVEMENTS = [
  {
    id: 'first_word',
    icon: '🌱',
    titleAr: 'البداية الأولى',
    titleEn: 'First Step',
    descAr: 'أضف أول كلمة إلى مكتبتك',
    descEn: 'Add your first word',
    check: ({ words }) => words.length >= 1
  },
  {
    id: 'collector_25',
    icon: '📚',
    titleAr: 'جامع المفردات',
    titleEn: 'Word Collector',
    descAr: 'اجمع 25 كلمة في مكتبتك',
    descEn: 'Collect 25 words',
    check: ({ words }) => words.length >= 25
  },
  {
    id: 'collector_100',
    icon: '🏛️',
    titleAr: 'مكتبة قوية',
    titleEn: 'Strong Library',
    descAr: 'اجمع 100 كلمة في مكتبتك',
    descEn: 'Collect 100 words',
    check: ({ words }) => words.length >= 100
  },
  {
    id: 'first_import',
    icon: '📄',
    titleAr: 'مستورد ذكي',
    titleEn: 'Smart Importer',
    descAr: 'استورد كلمات من PDF أو صورة',
    descEn: 'Import words from PDF or image',
    check: ({ meta }) => (meta.importsCount || 0) >= 1
  },
  {
    id: 'first_game',
    icon: '🎮',
    titleAr: 'لاعب نشط',
    titleEn: 'Active Learner',
    descAr: 'أكمل أول لعبة أو مراجعة',
    descEn: 'Complete your first game',
    check: ({ meta }) => (meta.gamesPlayed || 0) >= 1
  },
  {
    id: 'perfect_round',
    icon: '💎',
    titleAr: 'تركيز مثالي',
    titleEn: 'Perfect Round',
    descAr: 'أكمل جولة بدون أخطاء',
    descEn: 'Finish a round with 100% accuracy',
    check: ({ meta }) => (meta.perfectGames || 0) >= 1
  },
  {
    id: 'streak_3',
    icon: '🔥',
    titleAr: 'استمرارية 3 أيام',
    titleEn: '3-Day Streak',
    descAr: 'تعلّم 3 أيام متتالية',
    descEn: 'Study 3 days in a row',
    check: ({ meta }) => (meta.streak || 0) >= 3
  },
  {
    id: 'master_10',
    icon: '🏆',
    titleAr: 'متقن المفردات',
    titleEn: 'Vocab Master',
    descAr: 'أتقن 10 كلمات بالكامل',
    descEn: 'Master 10 words',
    check: ({ words }) => words.filter((w) => getWordStatus(w) === 'mastered').length >= 10
  }
];

export function evaluateAchievements(words, meta) {
  const unlocked = new Set(meta.unlockedAchievements || []);
  const newlyUnlocked = [];
  for (const ach of ACHIEVEMENTS) {
    if (!unlocked.has(ach.id) && ach.check({ words, meta })) {
      unlocked.add(ach.id);
      newlyUnlocked.push(ach);
    }
  }
  meta.unlockedAchievements = Array.from(unlocked);
  return newlyUnlocked;
}
