// Word Challenge — Main Application Controller
import { createTranslator, applyTranslations } from './i18n.js';
import {
  loadSettings,
  saveSettings,
  getAllWords,
  putWord,
  putManyWords,
  deleteWord,
  getMeta,
  saveMeta,
  getAllDailyLogs,
  incrementDailyLog,
  clearAllData,
  createWordRecord,
  normalizeEn,
  todayKey,
  buildBackupJSON,
  buildCSV,
  downloadFile,
  parseCSVWords,
  SAMPLE_WORDS
} from './db.js';
import {
  getWordStatus,
  isWordDue,
  applyReviewResult,
  formatNextReview,
  buildDailyReviewQueue,
  buildPeriodReviewQueue,
  getPeriodWordCount,
  getLevelInfo,
  updateStreak,
  ACHIEVEMENTS,
  evaluateAchievements
} from './srs.js';
import { parseExtractedText } from './parser.js';
import { processImportFiles } from './importer.js';
import { GameEngine } from './games.js';
import { escapeHtml, showToast, speakWord, confirmDialog } from './ui.js';
import {
  loadAccount,
  saveAccount,
  loadAdminConfig,
  saveAdminConfig,
  canUserModifyWords,
  currentMonthKey,
  buildWhatsAppUrl,
  isCloudConfigured,
  syncStudentProgress,
  fetchStudentsForAdmin,
  exportStudentsCSV,
  SUPABASE_SQL_SCHEMA
} from './cloud.js';

const state = {
  settings: loadSettings(),
  account: loadAccount(),
  adminCfg: loadAdminConfig(),
  adminUnlocked: false,
  adminStudents: [],
  words: [],
  meta: null,
  dailyLogs: [],
  currentView: 'dashboard',
  libFilter: 'all',
  libGroup: 'all',
  libSearch: '',
  libShown: 100,
  reviewItems: [],
  reviewIncompleteOnly: false
};

const t = createTranslator(() => state.settings.lang);
let gameEngine = null;

// --- Helpers ---
function getGroups() {
  const set = new Set();
  for (const w of state.words) {
    if (w.group) set.add(w.group);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

function getCompleteWords(group = 'all') {
  return state.words.filter((w) => {
    const ok = w.ar && w.ar.trim().length > 0;
    return ok && (group === 'all' || w.group === group);
  });
}

function statusBadgeHtml(status) {
  const map = {
    new: ['new', t('statusNew')],
    learning: ['learning', t('statusLearning')],
    mastered: ['mastered', t('statusMastered')],
    hard: ['hard', t('statusHard')],
    incomplete: ['incomplete', t('statusIncomplete')]
  };
  const [cls, label] = map[status] || map.new;
  return `<span class="badge ${cls}">${escapeHtml(label)}</span>`;
}

function applyTheme() {
  document.documentElement.setAttribute('data-theme', state.settings.theme);
  const icon = document.getElementById('theme-icon');
  if (icon) icon.textContent = state.settings.theme === 'dark' ? '☀️' : '🌙';
  const sel = document.getElementById('set-theme');
  if (sel) sel.value = state.settings.theme;
}

function syncSettingsUI() {
  applyTheme();
  applyTranslations(state.settings.lang);
  const setLang = document.getElementById('set-lang');
  if (setLang) setLang.value = state.settings.lang;
  const setGoal = document.getElementById('set-daily-goal');
  if (setGoal) setGoal.value = state.settings.dailyGoal || 30;
  const revGoal = document.getElementById('rev-daily-count');
  if (revGoal) revGoal.value = state.settings.dailyGoal || 30;
  const setTts = document.getElementById('set-tts-lang');
  if (setTts) setTts.value = state.settings.ttsLang;
  const remEn = document.getElementById('set-reminder-enabled');
  if (remEn) remEn.checked = Boolean(state.settings.reminderEnabled);
  const remTime = document.getElementById('set-reminder-time');
  if (remTime) remTime.value = state.settings.reminderTime || '19:00';
  updateTopbarTitle();
}

function updateTopbarTitle() {
  const map = {
    dashboard: 'navDashboard',
    import: 'navImport',
    library: 'navLibrary',
    games: 'navGames',
    review: 'navReview',
    stats: 'navStats',
    settings: 'navSettings',
    admin: 'navAdmin'
  };
  const el = document.getElementById('topbar-title');
  if (el) el.textContent = t(map[state.currentView] || 'navDashboard');
}

function getMonthlyReviewedCount() {
  const prefix = currentMonthKey();
  return state.dailyLogs
    .filter((l) => String(l.date || '').startsWith(prefix))
    .reduce((sum, l) => sum + (Number(l.reviewed) || 0), 0);
}

function syncAccountAndPermissionsUI() {
  const nameEl = document.getElementById('topbar-user-name');
  if (nameEl) {
    nameEl.textContent = state.account?.name
      ? state.account.name.split(/\s+/)[0]
      : t('loginBtn');
  }

  const allowed = canUserModifyWords(state.account, state.adminCfg);
  document.querySelectorAll('[data-action="open-add-word"], [data-goto="import"], [data-view="import"]').forEach((el) => {
    el.classList.toggle('hidden', !allowed);
  });
}

async function pushStudentProgress() {
  if (!state.account || !state.meta) return;
  await syncStudentProgress({
    account: state.account,
    adminCfg: state.adminCfg,
    stats: {
      monthlyReviewed: getMonthlyReviewedCount(),
      totalCorrect: state.meta.totalCorrect || 0,
      totalWrong: state.meta.totalWrong || 0,
      xp: state.meta.xp || 0,
      streak: state.meta.streak || 0,
      wordsCount: state.words.length
    }
  });
}

function openAuthModal() {
  const b = document.getElementById('auth-modal-backdrop');
  if (!b) return;
  document.getElementById('af-name').value = state.account?.name || '';
  document.getElementById('af-whatsapp').value = state.account?.whatsapp || '';
  document.getElementById('af-email').value = state.account?.email || '';
  document.getElementById('auth-logout-btn').classList.toggle('hidden', !state.account);
  b.classList.remove('hidden');
}

function closeAuthModal() {
  document.getElementById('auth-modal-backdrop')?.classList.add('hidden');
}

async function renderAdminView() {
  const lockCard = document.getElementById('admin-lock-card');
  const panel = document.getElementById('admin-panel-content');
  if (!lockCard || !panel) return;

  lockCard.classList.toggle('hidden', state.adminUnlocked);
  panel.classList.toggle('hidden', !state.adminUnlocked);
  if (!state.adminUnlocked) return;

  document.getElementById('admin-word-mode').value = state.adminCfg.wordAddMode || 'both';
  document.getElementById('admin-sb-url').value = state.adminCfg.supabaseUrl || '';
  document.getElementById('admin-sb-key').value = state.adminCfg.supabaseAnonKey || '';

  const cloudBadge = document.getElementById('admin-cloud-status');
  const isCloud = isCloudConfigured(state.adminCfg);
  cloudBadge.textContent = isCloud ? (state.settings.lang === 'ar' ? 'متصل بالسحابة' : 'Cloud Live') : (state.settings.lang === 'ar' ? 'محلي' : 'Local');
  cloudBadge.className = `badge ${isCloud ? 'mastered' : 'new'}`;

  const { source, students } = await fetchStudentsForAdmin(state.adminCfg);
  state.adminStudents = students;
  renderAdminStudentsTable(source);
}

function renderAdminStudentsTable(source = 'local') {
  const tbody = document.getElementById('admin-students-tbody');
  const summary = document.getElementById('admin-students-summary');
  const q = (document.getElementById('admin-student-search')?.value || '').trim().toLowerCase();

  const filtered = state.adminStudents.filter((s) => {
    if (!q) return true;
    return (
      String(s.name || '').toLowerCase().includes(q) ||
      String(s.whatsapp || '').toLowerCase().includes(q) ||
      String(s.email || '').toLowerCase().includes(q)
    );
  });

  const isAr = state.settings.lang === 'ar';
  summary.textContent = isAr
    ? `عدد الطلاب: ${filtered.length} • المصدر: ${source === 'cloud' ? 'سحابة Supabase (متزامن)' : 'تخزين الجهاز المحلي'}`
    : `Students: ${filtered.length} • Source: ${source === 'cloud' ? 'Supabase Cloud' : 'Local Browser'}`;

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;" class="muted">${isAr ? 'لا يوجد طلاب مسجلون بعد. سجّل بيانات طالب من زر «تسجيل» بالأعلى للتجربة.' : 'No registered students yet.'}</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map((s) => {
      const c = Number(s.total_correct || 0);
      const w = Number(s.total_wrong || 0);
      const acc = c + w > 0 ? Math.round((c / (c + w)) * 100) : 0;
      const waUrl = buildWhatsAppUrl(s.whatsapp, isAr ? `مرحبًا ${s.name}، أحسنت في مراجعة الكلمات! راجعت ${s.monthly_reviewed || 0} كلمة هذا الشهر.` : `Hi ${s.name}! Great progress: ${s.monthly_reviewed || 0} words this month.`);
      const last = s.last_active ? new Date(s.last_active).toLocaleDateString(isAr ? 'ar-EG' : 'en-US') : '—';
      return `
        <tr>
          <td style="font-weight:700;">${escapeHtml(s.name || '')}</td>
          <td class="en-text"><a href="${waUrl}" target="_blank" rel="noopener" style="color:var(--success);font-weight:700;">${escapeHtml(s.whatsapp || '—')}</a></td>
          <td class="en-text muted" style="font-size:0.82rem;">${escapeHtml(s.email || '—')}</td>
          <td><span class="badge learning">${Number(s.monthly_reviewed || 0)}</span></td>
          <td>${acc}%</td>
          <td style="font-weight:700;color:var(--primary);">${Number(s.xp || 0)}</td>
          <td class="muted" style="font-size:0.8rem;">${escapeHtml(last)}</td>
        </tr>
      `;
    })
    .join('');
}

function navigate(view) {
  if (gameEngine && gameEngine.active && view !== 'games') {
    gameEngine.exitToHub();
  }
  state.currentView = view;
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  document.getElementById(`view-${view}`)?.classList.add('active');

  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-view') === view);
  });

  updateTopbarTitle();
  renderCurrentView();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function refreshGroupSelectors() {
  const groups = getGroups();
  const dl = document.getElementById('groups-datalist');
  if (dl) {
    dl.innerHTML = groups.map((g) => `<option value="${escapeHtml(g)}"></option>`).join('');
  }
  for (const id of ['lib-group-filter', 'game-group-select']) {
    const sel = document.getElementById(id);
    if (!sel) continue;
    const prev = sel.value || 'all';
    sel.innerHTML = `<option value="all">${escapeHtml(t('allGroups'))}</option>` +
      groups.map((g) => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join('');
    sel.value = groups.includes(prev) ? prev : 'all';
  }
}

function notifyNewAchievements(list) {
  const isAr = state.settings.lang === 'ar';
  for (const a of list) {
    showToast(`${a.icon} ${isAr ? 'إنجاز جديد:' : 'Achievement unlocked:'} ${isAr ? a.titleAr : a.titleEn}`, 'success', 4200);
  }
}

async function checkAndSaveAchievements() {
  const fresh = evaluateAchievements(state.words, state.meta);
  if (fresh.length) {
    await saveMeta(state.meta);
    notifyNewAchievements(fresh);
  }
}

// --- Rendering ---
function renderChromeMetrics() {
  const lvl = getLevelInfo(state.meta.xp || 0);
  const levelLabel = `${t('levelWord')} ${lvl.level}`;

  const sbLvl = document.getElementById('sidebar-level-label');
  const sbXp = document.getElementById('sidebar-xp-label');
  const sbBar = document.getElementById('sidebar-xp-bar');
  if (sbLvl) sbLvl.textContent = levelLabel;
  if (sbXp) sbXp.textContent = `${state.meta.xp || 0} XP`;
  if (sbBar) sbBar.style.width = `${lvl.pct}%`;

  const streakEl = document.getElementById('streak-count');
  if (streakEl) streakEl.textContent = String(state.meta.streak || 0);

  const dueCount = state.words.filter((w) => isWordDue(w)).length;
  const incCount = state.words.filter((w) => getWordStatus(w) === 'incomplete').length;

  const dueBadge = document.getElementById('nav-due-badge');
  if (dueBadge) {
    dueBadge.textContent = String(dueCount);
    dueBadge.classList.toggle('hidden', dueCount === 0);
  }
  const incBadge = document.getElementById('nav-incomplete-badge');
  if (incBadge) {
    incBadge.textContent = String(incCount);
    incBadge.classList.toggle('hidden', incCount === 0);
  }
}

function renderDashboard() {
  const total = state.words.length;
  const mastered = state.words.filter((w) => getWordStatus(w) === 'mastered').length;
  const due = state.words.filter((w) => isWordDue(w)).length;
  const newCount = state.words.filter((w) => getWordStatus(w) === 'new').length;
  const incomplete = state.words.filter((w) => getWordStatus(w) === 'incomplete').length;
  const pct = total > 0 ? Math.round((mastered / total) * 100) : 0;

  document.getElementById('stat-total').textContent = total;
  document.getElementById('stat-mastered').textContent = mastered;
  document.getElementById('stat-due').textContent = due;
  document.getElementById('stat-new').textContent = newCount;

  const lvl = getLevelInfo(state.meta.xp || 0);
  document.getElementById('hero-level-badge').textContent = `${t('levelWord')} ${lvl.level} • ${state.meta.xp || 0} XP`;
  document.getElementById('hero-progress-pct').textContent = `${pct}%`;

  const circ = 314.16;
  const ring = document.getElementById('hero-ring-fg');
  if (ring) ring.style.strokeDashoffset = String(circ - (pct / 100) * circ);

  // Daily challenge (default 30 words/day)
  const today = state.dailyLogs.find((l) => l.date === todayKey());
  const reviewedToday = today ? today.reviewed : 0;
  const goal = Math.max(5, Number(state.settings.dailyGoal) || 30);
  const dailyPct = Math.min(100, Math.round((reviewedToday / goal) * 100));
  document.getElementById('daily-progress-badge').textContent = `${reviewedToday} / ${goal}`;
  document.getElementById('daily-progress-bar').style.width = `${dailyPct}%`;

  // Daily Reminder Banner (shows automatically when words exist and goal isn't met yet)
  const remBanner = document.getElementById('daily-reminder-banner');
  const remText = document.getElementById('daily-reminder-text');
  const completeCount = getCompleteWords().length;
  const remaining = Math.max(0, goal - reviewedToday);
  if (remBanner && remText) {
    const showBanner = completeCount > 0 && remaining > 0;
    remBanner.classList.toggle('hidden', !showBanner);
    if (showBanner) {
      remText.textContent = state.settings.lang === 'ar'
        ? `يتبقى لك ${remaining} كلمة اليوم من أصل ${goal} كلمة. وقت مثالي للمراجعة!`
        : `${remaining} word(s) left out of your ${goal}-word daily goal. Great time to review!`;
    }
  }

  // Show starter pack CTA if empty
  document.getElementById('btn-load-sample')?.classList.toggle('hidden', total > 0);

  // Incomplete banner
  const banner = document.getElementById('dash-incomplete-banner');
  const bannerText = document.getElementById('dash-incomplete-text');
  if (banner) {
    banner.classList.toggle('hidden', incomplete === 0);
    if (bannerText) {
      bannerText.textContent = state.settings.lang === 'ar'
        ? `لديك ${incomplete} كلمة بدون ترجمة عربية وتنتظر استكمال معناها.`
        : `You have ${incomplete} word(s) missing an Arabic translation.`;
    }
  }
}

function renderLibrary() {
  refreshGroupSelectors();
  const q = state.libSearch.trim().toLowerCase();
  const filtered = state.words
    .filter((w) => {
      if (state.libGroup !== 'all' && w.group !== state.libGroup) return false;
      const st = getWordStatus(w);
      if (state.libFilter === 'due') {
        if (!isWordDue(w)) return false;
      } else if (state.libFilter !== 'all' && st !== state.libFilter) {
        return false;
      }
      if (q) {
        return w.en.toLowerCase().includes(q) || (w.ar || '').toLowerCase().includes(q) || (w.group || '').toLowerCase().includes(q);
      }
      return true;
    })
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  const sub = document.getElementById('lib-count-sub');
  if (sub) {
    sub.textContent = state.settings.lang === 'ar'
      ? `${filtered.length} من ${state.words.length} كلمة`
      : `${filtered.length} of ${state.words.length} words`;
  }

  const tbody = document.getElementById('lib-table-body');
  const wrap = document.getElementById('lib-table-wrap');
  const empty = document.getElementById('lib-empty-state');

  if (!filtered.length) {
    wrap.classList.add('hidden');
    empty.classList.remove('hidden');
    return;
  }

  wrap.classList.remove('hidden');
  empty.classList.add('hidden');

  const pageSlice = filtered.slice(0, state.libShown);
  const moreWrap = document.getElementById('lib-load-more-wrap');
  const moreBtn = document.getElementById('btn-lib-load-more');
  if (moreWrap && moreBtn) {
    const remaining = filtered.length - pageSlice.length;
    moreWrap.classList.toggle('hidden', remaining <= 0);
    if (remaining > 0) {
      moreBtn.textContent = state.settings.lang === 'ar'
        ? `عرض المزيد (متبقي ${remaining} كلمة)`
        : `Show more (${remaining} remaining)`;
    }
  }

  tbody.innerHTML = pageSlice
    .map((w) => {
      const st = getWordStatus(w);
      return `
        <tr>
          <td>
            <div class="word-en-cell en-text">
              <button class="icon-btn sm" data-speak="${escapeHtml(w.en)}" type="button" title="Listen">🔊</button>
              <span>${escapeHtml(w.en)}</span>
            </div>
          </td>
          <td class="ar-text">${w.ar ? escapeHtml(w.ar) : `<span class="badge incomplete">${escapeHtml(t('statusIncomplete'))}</span>`}</td>
          <td><span class="badge group">${escapeHtml(w.group || 'General')}</span></td>
          <td>${statusBadgeHtml(st)}</td>
          <td class="muted" style="font-size:0.82rem;font-weight:700;">${escapeHtml(formatNextReview(w, state.settings.lang))}</td>
          <td>
            <div class="row-actions">
              <button class="icon-btn sm" data-edit-word="${w.id}" type="button" title="Edit">✏️</button>
              <button class="icon-btn sm" data-del-word="${w.id}" type="button" title="Delete">🗑️</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  tbody.querySelectorAll('[data-speak]').forEach((b) =>
    b.addEventListener('click', () => speakWord(b.getAttribute('data-speak'), state.settings.ttsLang))
  );
  tbody.querySelectorAll('[data-edit-word]').forEach((b) =>
    b.addEventListener('click', () => openWordModal(state.words.find((w) => w.id === b.getAttribute('data-edit-word'))))
  );
  tbody.querySelectorAll('[data-del-word]').forEach((b) =>
    b.addEventListener('click', async () => {
      const id = b.getAttribute('data-del-word');
      const w = state.words.find((x) => x.id === id);
      const ok = await confirmDialog({
        title: state.settings.lang === 'ar' ? 'حذف الكلمة' : 'Delete Word',
        message: state.settings.lang === 'ar' ? `هل تريد حذف "${w?.en}"؟` : `Delete "${w?.en}"?`,
        okLabel: state.settings.lang === 'ar' ? 'حذف' : 'Delete',
        cancelLabel: t('cancelBtn')
      });
      if (!ok) return;
      await deleteWord(id);
      state.words = state.words.filter((x) => x.id !== id);
      renderAll();
      showToast(state.settings.lang === 'ar' ? 'تم حذف الكلمة' : 'Word deleted', 'info');
    })
  );
}

function renderReview() {
  const due = state.words.filter((w) => isWordDue(w));
  const hard = state.words.filter((w) => w.hard);
  const mastered = state.words.filter((w) => getWordStatus(w) === 'mastered');
  const incomplete = state.words.filter((w) => getWordStatus(w) === 'incomplete');

  document.getElementById('rev-due-count').textContent = due.length;
  document.getElementById('rev-hard-count').textContent = hard.length;
  document.getElementById('rev-mastered-count').textContent = mastered.length;
  document.getElementById('rev-incomplete-count').textContent = incomplete.length;

  const wkEl = document.getElementById('rev-weekly-count');
  if (wkEl) wkEl.textContent = getPeriodWordCount(state.words, 7);
  const moEl = document.getElementById('rev-monthly-count');
  if (moEl) moEl.textContent = getPeriodWordCount(state.words, 30);
  const revGoal = document.getElementById('rev-daily-count');
  if (revGoal) revGoal.value = state.settings.dailyGoal || 30;

  const listEl = document.getElementById('review-word-list');
  const combined = [...hard, ...due.filter((d) => !hard.some((h) => h.id === d.id))].slice(0, 25);

  if (!combined.length) {
    listEl.innerHTML = `<div class="empty-state" style="padding:24px;"><div class="empty-icon">🎉</div><h3>${state.settings.lang === 'ar' ? 'لا توجد كلمات مستحقة الآن!' : 'No words due right now!'}</h3><p>${state.settings.lang === 'ar' ? 'يمكنك اللعب من قسم الألعاب أو إضافة كلمات جديدة.' : 'Play in the Games section or add new words.'}</p></div>`;
    return;
  }

  listEl.innerHTML = `
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>English</th>
            <th>${escapeHtml(t('colMeaning'))}</th>
            <th>${escapeHtml(t('colStatus'))}</th>
            <th>${escapeHtml(t('colNextReview'))}</th>
          </tr>
        </thead>
        <tbody>
          ${combined
            .map(
              (w) => `
            <tr>
              <td class="en-text" style="font-weight:700;">${escapeHtml(w.en)}</td>
              <td class="ar-text">${escapeHtml(w.ar)}</td>
              <td>${statusBadgeHtml(getWordStatus(w))}</td>
              <td class="muted" style="font-size:0.82rem;font-weight:700;">${escapeHtml(formatNextReview(w, state.settings.lang))}</td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderStats() {
  const lvl = getLevelInfo(state.meta.xp || 0);
  const isAr = state.settings.lang === 'ar';
  document.getElementById('stats-level-title').textContent = `${t('levelWord')} ${lvl.level}`;
  document.getElementById('stats-xp-total').textContent = `${state.meta.xp || 0} XP`;
  document.getElementById('stats-xp-next').textContent = isAr
    ? `${lvl.xpIntoLevel} / ${lvl.xpForNext} للمستوى التالي`
    : `${lvl.xpIntoLevel} / ${lvl.xpForNext} to next level`;
  document.getElementById('stats-level-bar').style.width = `${lvl.pct}%`;

  const c = state.meta.totalCorrect || 0;
  const w = state.meta.totalWrong || 0;
  const acc = c + w > 0 ? Math.round((c / (c + w)) * 100) : 0;

  document.getElementById('stats-correct').textContent = c;
  document.getElementById('stats-wrong').textContent = w;
  document.getElementById('stats-accuracy').textContent = `${acc}%`;
  document.getElementById('stats-streak').textContent = state.meta.streak || 0;

  // 7-day chart
  const chart = document.getElementById('weekly-chart');
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = todayKey(d);
    const log = state.dailyLogs.find((l) => l.date === key);
    const label = d.toLocaleDateString(isAr ? 'ar-EG' : 'en-US', { weekday: 'short' });
    days.push({ label, count: log ? log.reviewed : 0 });
  }
  const maxVal = Math.max(5, ...days.map((d) => d.count));
  chart.innerHTML = days
    .map(
      (d) => `
    <div class="bar-col">
      <span class="bar-val">${d.count}</span>
      <div class="bar-track">
        <div class="bar-fill" style="height:${Math.round((d.count / maxVal) * 100)}%;"></div>
      </div>
      <span class="bar-day">${escapeHtml(d.label)}</span>
    </div>
  `
    )
    .join('');

  // Achievements
  const unlockedSet = new Set(state.meta.unlockedAchievements || []);
  document.getElementById('achievements-grid').innerHTML = ACHIEVEMENTS.map((a) => {
    const ok = unlockedSet.has(a.id);
    return `
      <div class="achievement-card ${ok ? 'unlocked' : 'locked'}">
        <div class="ach-icon">${a.icon}</div>
        <div>
          <div class="ach-title">${escapeHtml(isAr ? a.titleAr : a.titleEn)}</div>
          <div class="ach-desc">${escapeHtml(isAr ? a.descAr : a.descEn)}</div>
        </div>
      </div>
    `;
  }).join('');
}

function renderReviewTable() {
  const section = document.getElementById('import-review-section');
  const tbody = document.getElementById('review-table-body');
  const summary = document.getElementById('review-summary-text');

  if (!state.reviewItems.length) {
    section.classList.add('hidden');
    return;
  }
  section.classList.remove('hidden');

  const selectedCount = state.reviewItems.filter((i) => i.selected).length;
  const incCount = state.reviewItems.filter((i) => i.isIncomplete).length;
  const dupCount = state.reviewItems.filter((i) => i.isDuplicate).length;
  const isAr = state.settings.lang === 'ar';

  summary.textContent = isAr
    ? `تم استخراج ${state.reviewItems.length} كلمة • محدد: ${selectedCount} • ناقصة بدون ترجمة: ${incCount} • مكررة: ${dupCount}`
    : `Extracted ${state.reviewItems.length} • Selected: ${selectedCount} • Incomplete: ${incCount} • Duplicate: ${dupCount}`;

  const shown = state.reviewIncompleteOnly
    ? state.reviewItems.filter((i) => i.isIncomplete)
    : state.reviewItems;

  document.getElementById('btn-rev-toggle-incomplete').textContent = state.reviewIncompleteOnly
    ? t('showAllBtn')
    : t('filterIncompleteBtn');

  tbody.innerHTML = shown
    .map((item) => {
      const badge = item.isIncomplete
        ? `<span class="badge incomplete">${escapeHtml(t('statusIncomplete'))}</span>`
        : item.isDuplicate
        ? `<span class="badge duplicate">${escapeHtml(t('statusDuplicate'))}</span>`
        : `<span class="badge mastered">${escapeHtml(t('statusCorrect'))}</span>`;
      return `
        <tr>
          <td><input type="checkbox" data-rev-check="${item.id}" ${item.selected ? 'checked' : ''} style="width:17px;height:17px;accent-color:var(--primary);" /></td>
          <td><input class="cell-input en-text" data-rev-en="${item.id}" value="${escapeHtml(item.en)}" /></td>
          <td><input class="cell-input ar-text" data-rev-ar="${item.id}" value="${escapeHtml(item.ar)}" placeholder="${isAr ? 'أدخل المعنى...' : 'Enter meaning...'}" /></td>
          <td>${badge}</td>
          <td>
            <div class="row-actions">
              <button class="icon-btn sm" data-rev-speak="${escapeHtml(item.en)}" type="button">🔊</button>
              <button class="icon-btn sm" data-rev-del="${item.id}" type="button">🗑️</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  tbody.querySelectorAll('[data-rev-check]').forEach((cb) =>
    cb.addEventListener('change', () => {
      const it = state.reviewItems.find((x) => x.id === cb.getAttribute('data-rev-check'));
      if (it) it.selected = cb.checked;
      renderReviewTable();
    })
  );

  tbody.querySelectorAll('[data-rev-en]').forEach((inp) =>
    inp.addEventListener('change', () => {
      const it = state.reviewItems.find((x) => x.id === inp.getAttribute('data-rev-en'));
      if (it) it.en = inp.value.trim();
    })
  );

  tbody.querySelectorAll('[data-rev-ar]').forEach((inp) =>
    inp.addEventListener('change', () => {
      const it = state.reviewItems.find((x) => x.id === inp.getAttribute('data-rev-ar'));
      if (it) {
        it.ar = inp.value.trim();
        it.isIncomplete = !it.ar;
      }
      renderReviewTable();
    })
  );

  tbody.querySelectorAll('[data-rev-speak]').forEach((b) =>
    b.addEventListener('click', () => speakWord(b.getAttribute('data-rev-speak'), state.settings.ttsLang))
  );

  tbody.querySelectorAll('[data-rev-del]').forEach((b) =>
    b.addEventListener('click', () => {
      const id = b.getAttribute('data-rev-del');
      state.reviewItems = state.reviewItems.filter((x) => x.id !== id);
      renderReviewTable();
    })
  );
}

function renderCurrentView() {
  renderChromeMetrics();
  syncAccountAndPermissionsUI();
  refreshGroupSelectors();
  if (state.currentView === 'dashboard') renderDashboard();
  else if (state.currentView === 'library') renderLibrary();
  else if (state.currentView === 'review') renderReview();
  else if (state.currentView === 'stats') renderStats();
  else if (state.currentView === 'admin') renderAdminView();
}

function renderAll() {
  renderChromeMetrics();
  syncAccountAndPermissionsUI();
  refreshGroupSelectors();
  renderDashboard();
  renderLibrary();
  renderReview();
  renderStats();
  if (state.currentView === 'admin') renderAdminView();
}

// --- Word Modal ---
function openWordModal(word = null) {
  if (!canUserModifyWords(state.account, state.adminCfg)) {
    showToast(t('adminOnlyToast'), 'warning');
    return;
  }
  const backdrop = document.getElementById('word-modal-backdrop');
  const title = document.getElementById('word-modal-title');
  document.getElementById('wf-id').value = word ? word.id : '';
  document.getElementById('wf-en').value = word ? word.en : '';
  document.getElementById('wf-ar').value = word ? word.ar : '';
  document.getElementById('wf-example').value = word ? word.example || '' : '';
  document.getElementById('wf-note').value = word ? word.note || '' : '';
  document.getElementById('wf-group').value = word ? word.group || 'General' : 'General';
  title.textContent = word ? t('editWordModalTitle') : t('addWordModalTitle');
  backdrop.classList.remove('hidden');
  document.getElementById('wf-en').focus();
}

function closeWordModal() {
  document.getElementById('word-modal-backdrop').classList.add('hidden');
}

// --- Import Pipeline ---
function showFileThumbnails(files) {
  const strip = document.getElementById('import-preview-strip');
  const imgFiles = Array.from(files).filter((f) => f.type.startsWith('image/'));
  if (!imgFiles.length) {
    strip.classList.add('hidden');
    strip.innerHTML = '';
    return;
  }
  strip.classList.remove('hidden');
  strip.innerHTML = '';
  for (const f of imgFiles) {
    const url = URL.createObjectURL(f);
    const div = document.createElement('div');
    div.className = 'img-thumb';
    div.innerHTML = `<img src="${url}" alt="${escapeHtml(f.name)}" /><span>${escapeHtml(f.name)}</span>`;
    strip.appendChild(div);
  }
}

async function handleImportFiles(fileList) {
  const files = Array.from(fileList || []).filter((f) => f.size > 0);
  if (!files.length) return;

  showFileThumbnails(files);
  const progressBox = document.getElementById('import-progress');
  const statusEl = document.getElementById('import-status-text');
  const pctEl = document.getElementById('import-percent-text');
  const fillEl = document.getElementById('import-progress-fill');

  progressBox.classList.remove('hidden');
  statusEl.textContent = state.settings.lang === 'ar' ? 'جاري التحضير...' : 'Preparing...';
  pctEl.textContent = '0%';
  fillEl.style.width = '0%';

  try {
    const text = await processImportFiles(
      files,
      {
        forceOcr: document.getElementById('opt-force-ocr').checked,
        enhanceImg: document.getElementById('opt-enhance-img').checked,
        ocrArabic: document.getElementById('opt-ocr-ara').checked
      },
      (msg, pct) => {
        statusEl.textContent = msg;
        pctEl.textContent = `${pct}%`;
        fillEl.style.width = `${pct}%`;
      }
    );

    const rawInput = document.getElementById('raw-text-input');
    rawInput.value = text;
    if (!text.trim()) {
      showToast(state.settings.lang === 'ar' ? 'لم يتم العثور على نص واضح في الملف.' : 'No clear text found in file.', 'warning');
      return;
    }

    const existingSet = new Set(state.words.map((w) => w.enNorm || normalizeEn(w.en)));
    state.reviewItems = parseExtractedText(text, existingSet);
    state.reviewIncompleteOnly = false;
    renderReviewTable();

    if (state.reviewItems.length) {
      showToast(
        state.settings.lang === 'ar'
          ? `تم استخراج ${state.reviewItems.length} كلمة! راجعها ثم اضغط حفظ.`
          : `Extracted ${state.reviewItems.length} words! Review & save.`,
        'success'
      );
      document.getElementById('import-review-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      showToast(state.settings.lang === 'ar' ? 'تم استخراج النص، يمكنك تعديله في المربع بالأسفل.' : 'Text extracted; check the raw text box below.', 'info');
      document.getElementById('raw-text-details').open = true;
    }
  } catch (err) {
    console.error(err);
    showToast(
      state.settings.lang === 'ar'
        ? 'حدث خطأ أثناء قراءة الملف. تأكد من الاتصال بالإنترنت أول مرة لتحميل OCR.'
        : 'Error reading file. Check internet connection for first-time OCR download.',
      'error',
      4500
    );
  } finally {
    setTimeout(() => progressBox.classList.add('hidden'), 1200);
  }
}

// --- Games Launch ---
function launchGame(mode, forceSource = null) {
  const group = document.getElementById('game-group-select')?.value || 'all';
  const source = forceSource || document.getElementById('game-mode-filter')?.value || 'all';
  const allComplete = getCompleteWords(group);
  const minNeeded = mode === 'mcq' || mode === 'speed' || mode === 'match' ? 4 : 1;

  if (allComplete.length < minNeeded) {
    showToast(t('needMoreWords', { n: minNeeded }), 'warning');
    return;
  }

  let pool = [...allComplete];
  if (source === 'due') {
    const due = pool.filter((w) => isWordDue(w));
    if (due.length) pool = due;
  } else if (source === 'hard') {
    const hard = pool.filter((w) => w.hard);
    if (!hard.length) {
      showToast(state.settings.lang === 'ar' ? 'لا توجد كلمات صعبة حاليًا!' : 'No hard words right now!', 'info');
      return;
    }
    pool = hard;
  } else if (source === 'new') {
    const nw = pool.filter((w) => getWordStatus(w) === 'new');
    if (nw.length) pool = nw;
  }

  navigate('games');
  gameEngine.start(mode, pool, allComplete);
}

function launchSmartReview(kind, gameMode = 'flash') {
  const allComplete = getCompleteWords('all');
  if (allComplete.length < 1) {
    showToast(t('needMoreWords', { n: 1 }), 'warning');
    return;
  }
  const goal = Math.max(5, Math.min(200, Number(state.settings.dailyGoal) || 30));
  let queue = [];
  let limit = goal;

  if (kind === 'daily') {
    queue = buildDailyReviewQueue(state.words, goal);
    limit = queue.length;
  } else if (kind === 'weekly') {
    queue = buildPeriodReviewQueue(state.words, 7, 50);
    limit = queue.length;
  } else if (kind === 'monthly') {
    queue = buildPeriodReviewQueue(state.words, 30, 80);
    limit = queue.length;
  }

  if (!queue.length) {
    showToast(t('needMoreWords', { n: 1 }), 'warning');
    return;
  }
  navigate('games');
  gameEngine.start(gameMode, queue, allComplete, { preserveOrder: true, limit });
}

// --- Backup & Restore ---
function exportJsonBackup() {
  const content = buildBackupJSON(state.words, state.meta, state.dailyLogs, state.settings);
  downloadFile(`word-challenge-backup-${todayKey()}.json`, content, 'application/json;charset=utf-8');
  showToast(state.settings.lang === 'ar' ? 'تم تنزيل النسخة الاحتياطية JSON' : 'JSON backup downloaded', 'success');
}

function exportCsvBackup() {
  const content = buildCSV(state.words);
  downloadFile(`word-challenge-words-${todayKey()}.csv`, content, 'text/csv;charset=utf-8');
  showToast(state.settings.lang === 'ar' ? 'تم تنزيل ملف CSV بنجاح' : 'CSV file downloaded', 'success');
}

async function handleBackupRestore(file) {
  if (!file) return;
  try {
    const text = await file.text();
    if (/\.json$/i.test(file.name)) {
      const data = JSON.parse(text);
      if (Array.isArray(data.words)) {
        const existingMap = new Map(state.words.map((w) => [normalizeEn(w.en), w]));
        let added = 0;
        const toSave = [];
        for (const w of data.words) {
          if (!w.en) continue;
          const norm = normalizeEn(w.en);
          if (!existingMap.has(norm)) {
            toSave.push(w.id ? w : createWordRecord(w));
            added++;
          }
        }
        if (toSave.length) {
          await putManyWords(toSave);
          state.words = await getAllWords();
        }
        if (data.meta && typeof data.meta.xp === 'number' && data.meta.xp > (state.meta.xp || 0)) {
          state.meta = { ...state.meta, ...data.meta };
          await saveMeta(state.meta);
        }
        renderAll();
        showToast(state.settings.lang === 'ar' ? `تمت استعادة ${added} كلمة جديدة` : `Restored ${added} new words`, 'success');
      }
    } else if (/\.csv$/i.test(file.name)) {
      const parsed = parseCSVWords(text);
      const existingSet = new Set(state.words.map((w) => normalizeEn(w.en)));
      const fresh = parsed.filter((w) => !existingSet.has(w.enNorm));
      if (fresh.length) {
        await putManyWords(fresh);
        state.words = await getAllWords();
      }
      renderAll();
      showToast(state.settings.lang === 'ar' ? `تم استيراد ${fresh.length} كلمة من CSV` : `Imported ${fresh.length} words from CSV`, 'success');
    }
  } catch (err) {
    console.error(err);
    showToast(state.settings.lang === 'ar' ? 'تعذر قراءة ملف النسخة الاحتياطية' : 'Could not parse backup file', 'error');
  }
}

// --- Bind Events ---
function bindEvents() {
  // Nav buttons
  document.querySelectorAll('[data-view]').forEach((btn) =>
    btn.addEventListener('click', () => navigate(btn.getAttribute('data-view')))
  );
  document.getElementById('btn-open-account')?.addEventListener('click', openAuthModal);
  document.getElementById('auth-modal-close')?.addEventListener('click', closeAuthModal);
  document.getElementById('auth-cancel-btn')?.addEventListener('click', closeAuthModal);
  document.getElementById('auth-logout-btn')?.addEventListener('click', () => {
    state.account = null;
    saveAccount(null);
    closeAuthModal();
    syncAccountAndPermissionsUI();
    showToast(state.settings.lang === 'ar' ? 'تم تسجيل الخروج' : 'Signed out', 'info');
  });
  document.getElementById('auth-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('af-name').value.trim();
    const whatsapp = document.getElementById('af-whatsapp').value.trim();
    const email = document.getElementById('af-email').value.trim();
    if (!name || !whatsapp) return;
    state.account = {
      id: state.account?.id || ('st_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6)),
      role: 'student',
      name,
      whatsapp,
      email
    };
    saveAccount(state.account);
    await pushStudentProgress();
    closeAuthModal();
    syncAccountAndPermissionsUI();
    showToast(state.settings.lang === 'ar' ? `أهلًا ${name}! تم حفظ بياناتك بنجاح.` : `Welcome ${name}!`, 'success');
  });

  // Admin panel controls
  document.getElementById('admin-pin-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const pin = document.getElementById('admin-pin-input').value.trim();
    if (pin === (state.adminCfg.adminPin || '1234')) {
      state.adminUnlocked = true;
      document.getElementById('admin-pin-input').value = '';
      renderAdminView();
      showToast(state.settings.lang === 'ar' ? 'تم دخول المعلم بنجاح' : 'Admin unlocked', 'success');
    } else {
      showToast(state.settings.lang === 'ar' ? 'رمز الدخول غير صحيح' : 'Incorrect PIN', 'error');
    }
  });
  document.getElementById('admin-word-mode')?.addEventListener('change', (e) => {
    state.adminCfg.wordAddMode = e.target.value;
    saveAdminConfig(state.adminCfg);
    syncAccountAndPermissionsUI();
    showToast(state.settings.lang === 'ar' ? 'تم تحديث صلاحية إضافة الكلمات' : 'Permission mode updated', 'success');
  });
  document.getElementById('btn-save-admin-pin')?.addEventListener('click', () => {
    const newPin = document.getElementById('admin-new-pin').value.trim();
    if (newPin.length < 4) {
      showToast(state.settings.lang === 'ar' ? 'اختر رمزًا من 4 أرقام على الأقل' : 'PIN must be at least 4 characters', 'warning');
      return;
    }
    state.adminCfg.adminPin = newPin;
    saveAdminConfig(state.adminCfg);
    document.getElementById('admin-new-pin').value = '';
    showToast(state.settings.lang === 'ar' ? 'تم تغيير رمز الدخول' : 'Admin PIN updated', 'success');
  });
  document.getElementById('btn-save-cloud')?.addEventListener('click', async () => {
    state.adminCfg.supabaseUrl = document.getElementById('admin-sb-url').value.trim();
    state.adminCfg.supabaseAnonKey = document.getElementById('admin-sb-key').value.trim();
    saveAdminConfig(state.adminCfg);
    await renderAdminView();
    showToast(state.settings.lang === 'ar' ? 'تم حفظ إعدادات السحابة' : 'Cloud settings saved', 'success');
  });
  document.getElementById('btn-copy-sql')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(SUPABASE_SQL_SCHEMA);
      showToast(state.settings.lang === 'ar' ? 'تم نسخ كود SQL!' : 'SQL copied!', 'success');
    } catch {
      showToast('Copied failed — check README.md', 'warning');
    }
  });
  document.getElementById('admin-student-search')?.addEventListener('input', () => renderAdminStudentsTable(isCloudConfigured(state.adminCfg) ? 'cloud' : 'local'));
  document.getElementById('btn-admin-export-csv')?.addEventListener('click', () => {
    if (!state.adminStudents.length) {
      showToast(state.settings.lang === 'ar' ? 'لا يوجد طلاب للتصدير بعد' : 'No students to export', 'info');
      return;
    }
    downloadFile(`word-challenge-students-${todayKey()}.csv`, exportStudentsCSV(state.adminStudents), 'text/csv;charset=utf-8');
    showToast(state.settings.lang === 'ar' ? 'تم تصدير تقرير الطلاب CSV' : 'Students CSV exported', 'success');
  });
  document.querySelectorAll('[data-goto]').forEach((btn) =>
    btn.addEventListener('click', () => navigate(btn.getAttribute('data-goto')))
  );
  document.querySelectorAll('[data-action="open-add-word"]').forEach((btn) =>
    btn.addEventListener('click', () => openWordModal(null))
  );
  document.querySelectorAll('[data-quick-game]').forEach((btn) =>
    btn.addEventListener('click', () => launchGame(btn.getAttribute('data-quick-game')))
  );

  // Theme & Lang toggles
  document.getElementById('theme-toggle').addEventListener('click', () => {
    state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
    saveSettings(state.settings);
    applyTheme();
  });

  document.getElementById('lang-toggle').addEventListener('click', () => {
    state.settings.lang = state.settings.lang === 'ar' ? 'en' : 'ar';
    saveSettings(state.settings);
    syncSettingsUI();
    renderAll();
  });

  // Settings view inputs
  document.getElementById('set-theme').addEventListener('change', (e) => {
    state.settings.theme = e.target.value;
    saveSettings(state.settings);
    applyTheme();
  });
  document.getElementById('set-lang').addEventListener('change', (e) => {
    state.settings.lang = e.target.value;
    saveSettings(state.settings);
    syncSettingsUI();
    renderAll();
  });
  document.getElementById('set-daily-goal').addEventListener('change', (e) => {
    const val = Math.max(5, Math.min(200, Number(e.target.value) || 30));
    state.settings.dailyGoal = val;
    const revGoal = document.getElementById('rev-daily-count');
    if (revGoal) revGoal.value = val;
    saveSettings(state.settings);
    renderDashboard();
  });

  document.getElementById('rev-daily-count')?.addEventListener('change', (e) => {
    const val = Math.max(5, Math.min(200, Number(e.target.value) || 30));
    state.settings.dailyGoal = val;
    const setGoal = document.getElementById('set-daily-goal');
    if (setGoal) setGoal.value = val;
    saveSettings(state.settings);
    renderDashboard();
  });
  document.getElementById('set-tts-lang').addEventListener('change', (e) => {
    state.settings.ttsLang = e.target.value;
    saveSettings(state.settings);
  });

  // Daily Reminder Settings
  document.getElementById('set-reminder-enabled').addEventListener('change', async (e) => {
    const enabled = e.target.checked;
    if (enabled && 'Notification' in window) {
      if (Notification.permission === 'default') {
        const perm = await Notification.requestPermission();
        if (perm === 'granted') showToast(t('reminderPermGranted'), 'success');
        else showToast(t('reminderPermDenied'), 'warning');
      } else if (Notification.permission === 'denied') {
        showToast(t('reminderPermDenied'), 'warning');
      } else {
        showToast(t('reminderPermGranted'), 'success');
      }
    } else if (enabled) {
      showToast(t('reminderNotSupported'), 'info');
    }
    state.settings.reminderEnabled = enabled;
    saveSettings(state.settings);
  });

  document.getElementById('set-reminder-time').addEventListener('change', (e) => {
    state.settings.reminderTime = e.target.value || '19:00';
    saveSettings(state.settings);
  });

  document.getElementById('btn-test-reminder').addEventListener('click', () => {
    sendDailyNotification(true);
  });

  // Dashboard CTAs
  document.getElementById('btn-start-daily').addEventListener('click', () => launchSmartReview('daily', 'flash'));
  document.getElementById('btn-reminder-start').addEventListener('click', () => launchSmartReview('daily', 'flash'));
  document.getElementById('btn-fix-incomplete').addEventListener('click', () => {
    state.libFilter = 'incomplete';
    document.querySelectorAll('#lib-status-filters .pill-btn').forEach((b) =>
      b.classList.toggle('active', b.getAttribute('data-filter') === 'incomplete')
    );
    navigate('library');
  });
  document.getElementById('btn-load-sample').addEventListener('click', async () => {
    const records = SAMPLE_WORDS.map((w) => createWordRecord(w));
    await putManyWords(records);
    state.words = await getAllWords();
    await checkAndSaveAchievements();
    renderAll();
    showToast(state.settings.lang === 'ar' ? 'تمت إضافة 12 كلمة تجريبية! جرب الألعاب الآن.' : '12 sample words loaded! Try the games.', 'success');
  });

  // Word Modal
  document.getElementById('word-modal-close').addEventListener('click', closeWordModal);
  document.getElementById('word-modal-cancel').addEventListener('click', closeWordModal);
  document.getElementById('word-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('wf-id').value;
    const en = document.getElementById('wf-en').value.trim();
    const ar = document.getElementById('wf-ar').value.trim();
    const example = document.getElementById('wf-example').value.trim();
    const note = document.getElementById('wf-note').value.trim();
    const group = document.getElementById('wf-group').value.trim() || 'General';
    if (!en) return;

    if (id) {
      const existing = state.words.find((w) => w.id === id);
      if (existing) {
        const updated = { ...existing, en, ar, example, note, group };
        await putWord(updated);
        state.words = state.words.map((w) => (w.id === id ? updated : w));
        showToast(state.settings.lang === 'ar' ? 'تم تحديث الكلمة' : 'Word updated', 'success');
      }
    } else {
      const dup = state.words.find((w) => w.enNorm === normalizeEn(en));
      if (dup) {
        showToast(state.settings.lang === 'ar' ? 'هذه الكلمة موجودة بالفعل في مكتبتك' : 'This word already exists in your library', 'warning');
        return;
      }
      const record = createWordRecord({ en, ar, example, note, group });
      await putWord(record);
      state.words.push(record);
      await checkAndSaveAchievements();
      showToast(state.settings.lang === 'ar' ? 'تمت إضافة الكلمة بنجاح' : 'Word added', 'success');
    }

    closeWordModal();
    renderAll();
  });

  // Import dropzone & buttons
  const dropzone = document.getElementById('import-dropzone');
  const fileInput = document.getElementById('import-file-input');
  const camInput = document.getElementById('import-camera-input');

  document.getElementById('btn-choose-files').addEventListener('click', (e) => {
    e.stopPropagation();
    fileInput.click();
  });
  document.getElementById('btn-choose-camera').addEventListener('click', (e) => {
    e.stopPropagation();
    camInput.click();
  });
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    handleImportFiles(e.dataTransfer.files);
  });

  fileInput.addEventListener('change', (e) => {
    handleImportFiles(e.target.files);
    e.target.value = '';
  });
  camInput.addEventListener('change', (e) => {
    handleImportFiles(e.target.files);
    e.target.value = '';
  });

  // Paste image from clipboard (Ctrl+V anywhere on import view)
  document.addEventListener('paste', (e) => {
    if (state.currentView !== 'import') return;
    if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT') return;
    const files = Array.from(e.clipboardData?.files || []).filter((f) => f.type.startsWith('image/') || f.type === 'application/pdf');
    if (files.length) {
      e.preventDefault();
      handleImportFiles(files);
    }
  });

  document.getElementById('btn-paste-image').addEventListener('click', async () => {
    try {
      if (!navigator.clipboard || !navigator.clipboard.read) {
        showToast(state.settings.lang === 'ar' ? 'استخدم Ctrl+V للصق الصورة مباشرة' : 'Press Ctrl+V to paste an image', 'info');
        return;
      }
      const items = await navigator.clipboard.read();
      const files = [];
      for (const item of items) {
        for (const type of item.types) {
          if (type.startsWith('image/')) {
            const blob = await item.getType(type);
            files.push(new File([blob], `pasted-${Date.now()}.png`, { type }));
          }
        }
      }
      if (files.length) handleImportFiles(files);
      else showToast(state.settings.lang === 'ar' ? 'لا توجد صورة في الحافظة' : 'No image found in clipboard', 'warning');
    } catch {
      showToast(state.settings.lang === 'ar' ? 'اضغط Ctrl+V للصق الصورة' : 'Press Ctrl+V to paste an image', 'info');
    }
  });

  // Raw text parser
  document.getElementById('btn-parse-raw').addEventListener('click', () => {
    const raw = document.getElementById('raw-text-input').value;
    if (!raw.trim()) return;
    const existingSet = new Set(state.words.map((w) => w.enNorm || normalizeEn(w.en)));
    state.reviewItems = parseExtractedText(raw, existingSet);
    state.reviewIncompleteOnly = false;
    renderReviewTable();
    showToast(
      state.settings.lang === 'ar'
        ? `تم تحليل ${state.reviewItems.length} كلمة`
        : `Parsed ${state.reviewItems.length} words`,
      'success'
    );
  });
  document.getElementById('btn-clear-raw').addEventListener('click', () => {
    document.getElementById('raw-text-input').value = '';
  });

  // Review table actions
  document.getElementById('btn-rev-select-all').addEventListener('click', () => {
    state.reviewItems.forEach((i) => (i.selected = true));
    renderReviewTable();
  });
  document.getElementById('btn-rev-unselect-all').addEventListener('click', () => {
    state.reviewItems.forEach((i) => (i.selected = false));
    renderReviewTable();
  });
  document.getElementById('btn-rev-toggle-incomplete').addEventListener('click', () => {
    state.reviewIncompleteOnly = !state.reviewIncompleteOnly;
    renderReviewTable();
  });
  document.getElementById('btn-rev-merge-dups').addEventListener('click', () => {
    const map = new Map();
    for (const item of state.reviewItems) {
      const k = normalizeEn(item.en);
      if (!k) continue;
      if (!map.has(k)) {
        map.set(k, { ...item });
      } else {
        const existing = map.get(k);
        if (!existing.ar && item.ar) {
          existing.ar = item.ar;
          existing.isIncomplete = false;
        }
        existing.isDuplicate = false;
      }
    }
    state.reviewItems = Array.from(map.values());
    renderReviewTable();
    showToast(state.settings.lang === 'ar' ? 'تم دمج الكلمات المكررة' : 'Duplicates merged', 'info');
  });

  document.getElementById('btn-rev-save').addEventListener('click', async () => {
    const group = document.getElementById('import-group-name').value.trim() || 'Imported';
    const selected = state.reviewItems.filter((i) => i.selected && i.en.trim());
    if (!selected.length) {
      showToast(state.settings.lang === 'ar' ? 'حدد كلمة واحدة على الأقل للحفظ' : 'Select at least one word to save', 'warning');
      return;
    }

    const existingSet = new Set(state.words.map((w) => w.enNorm || normalizeEn(w.en)));
    const newRecords = [];
    for (const it of selected) {
      const norm = normalizeEn(it.en);
      if (existingSet.has(norm)) continue;
      existingSet.add(norm);
      newRecords.push(createWordRecord({ en: it.en, ar: it.ar, group }));
    }

    if (newRecords.length) {
      await putManyWords(newRecords);
      state.words = await getAllWords();
      state.meta.importsCount = (state.meta.importsCount || 0) + 1;
      await saveMeta(state.meta);
      await checkAndSaveAchievements();
    }

    state.reviewItems = [];
    renderReviewTable();
    renderAll();
    showToast(
      state.settings.lang === 'ar'
        ? `تم حفظ ${newRecords.length} كلمة جديدة في المكتبة 🎉`
        : `Saved ${newRecords.length} new words to your library 🎉`,
      'success'
    );
    navigate('library');
  });

  // Library filters
  document.getElementById('lib-search').addEventListener('input', (e) => {
    state.libSearch = e.target.value;
    state.libShown = 100;
    renderLibrary();
  });
  document.getElementById('lib-group-filter').addEventListener('change', (e) => {
    state.libGroup = e.target.value;
    state.libShown = 100;
    renderLibrary();
  });
  document.querySelectorAll('#lib-status-filters .pill-btn').forEach((btn) =>
    btn.addEventListener('click', () => {
      state.libFilter = btn.getAttribute('data-filter');
      state.libShown = 100;
      document.querySelectorAll('#lib-status-filters .pill-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      renderLibrary();
    })
  );
  document.getElementById('btn-lib-load-more')?.addEventListener('click', () => {
    state.libShown += 100;
    renderLibrary();
  });

  // Games hub cards
  document.querySelectorAll('[data-start-game]').forEach((card) =>
    card.addEventListener('click', () => launchGame(card.getAttribute('data-start-game')))
  );

  // Review buttons (Daily Mix, Weekly, Monthly)
  document.getElementById('btn-review-daily')?.addEventListener('click', () => launchSmartReview('daily', 'flash'));
  document.getElementById('btn-review-weekly')?.addEventListener('click', () => launchSmartReview('weekly', 'flash'));
  document.getElementById('btn-review-monthly')?.addEventListener('click', () => launchSmartReview('monthly', 'flash'));
  document.getElementById('btn-review-mcq')?.addEventListener('click', () => launchGame('mcq', 'due'));

  // Export / Restore / Reset
  const backupInput = document.getElementById('backup-file-input');
  document.getElementById('btn-export-json').addEventListener('click', exportJsonBackup);
  document.getElementById('btn-export-csv').addEventListener('click', exportCsvBackup);
  document.getElementById('btn-set-export-json').addEventListener('click', exportJsonBackup);
  document.getElementById('btn-set-export-csv').addEventListener('click', exportCsvBackup);
  document.getElementById('btn-import-backup').addEventListener('click', () => backupInput.click());
  document.getElementById('btn-set-import-backup').addEventListener('click', () => backupInput.click());
  backupInput.addEventListener('change', (e) => {
    handleBackupRestore(e.target.files[0]);
    e.target.value = '';
  });

  document.getElementById('btn-reset-all').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: state.settings.lang === 'ar' ? 'حذف جميع البيانات' : 'Delete All Data',
      message: state.settings.lang === 'ar'
        ? 'سيتم حذف كل الكلمات والتقدم والإنجازات من هذا المتصفح نهائيًا. هل أنت متأكد؟'
        : 'This will permanently delete all words, progress, and achievements from this browser. Continue?',
      okLabel: state.settings.lang === 'ar' ? 'حذف الكل' : 'Delete All',
      cancelLabel: t('cancelBtn')
    });
    if (!ok) return;
    await clearAllData();
    state.words = [];
    state.meta = await getMeta();
    state.dailyLogs = [];
    renderAll();
    showToast(state.settings.lang === 'ar' ? 'تم مسح البيانات' : 'All data cleared', 'info');
  });
}

// --- Bootstrap ---
async function init() {
  state.words = await getAllWords();
  state.meta = await getMeta();
  state.dailyLogs = await getAllDailyLogs();

  gameEngine = new GameEngine({
    root: document.getElementById('game-arena-root'),
    hub: document.getElementById('games-hub'),
    t,
    getLang: () => state.settings.lang,
    getTtsLang: () => state.settings.ttsLang,
    onAnswer: async ({ word, quality, xp }) => {
      const updated = applyReviewResult(word, quality);
      await putWord(updated);
      state.words = state.words.map((w) => (w.id === updated.id ? updated : w));

      const isCorrect = quality !== 'again';
      state.meta.xp = (state.meta.xp || 0) + xp;
      if (isCorrect) state.meta.totalCorrect = (state.meta.totalCorrect || 0) + 1;
      else state.meta.totalWrong = (state.meta.totalWrong || 0) + 1;
      updateStreak(state.meta);
      await saveMeta(state.meta);

      await incrementDailyLog(todayKey(), {
        correct: isCorrect ? 1 : 0,
        wrong: isCorrect ? 0 : 1,
        xp
      });
      state.dailyLogs = await getAllDailyLogs();
      renderChromeMetrics();
    },
    onSessionEnd: async ({ correct, wrong, bonusXp = 0 }) => {
      state.meta.gamesPlayed = (state.meta.gamesPlayed || 0) + 1;
      if (correct > 0 && wrong === 0) state.meta.perfectGames = (state.meta.perfectGames || 0) + 1;
      if (bonusXp > 0) state.meta.xp = (state.meta.xp || 0) + bonusXp;
      await saveMeta(state.meta);
      await checkAndSaveAchievements();
      await pushStudentProgress();
      renderAll();
    }
  });

  syncSettingsUI();
  bindEvents();
  renderAll();

  // Register Service Worker for offline PWA support on GitHub Pages
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // Start lightweight daily reminder checker
  checkDailyReminder();
  setInterval(checkDailyReminder, 60000);
}

function sendDailyNotification(isTest = false) {
  const goal = Math.max(5, Number(state.settings.dailyGoal) || 30);
  const todayLog = state.dailyLogs.find((l) => l.date === todayKey());
  const done = todayLog ? todayLog.reviewed : 0;
  const remaining = Math.max(0, goal - done);
  const isAr = state.settings.lang === 'ar';
  const title = isAr ? 'Word Challenge — تذكير المراجعة اليومية' : 'Word Challenge — Daily Review';
  const body = isTest
    ? (isAr ? `اختبار ناجح! هدفك اليومي هو مراجعة ${goal} كلمة.` : `Test successful! Your daily goal is ${goal} words.`)
    : (isAr ? `يتبقى لك ${remaining} كلمة اليوم من أصل ${goal} كلمة. افتح التطبيق وابدأ المراجعة!` : `${remaining} of ${goal} words left today. Open the app to review!`);

  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(title, { body, icon: './assets/icon.svg' });
    } catch {
      showToast(body, 'info', 4500);
    }
  } else {
    showToast(body, 'info', 4500);
  }
}

function checkDailyReminder() {
  if (!state.settings.reminderEnabled) return;
  if (getCompleteWords().length === 0) return;

  const today = todayKey();
  if (state.settings.lastReminderDate === today) return;

  const goal = Math.max(5, Number(state.settings.dailyGoal) || 30);
  const todayLog = state.dailyLogs.find((l) => l.date === today);
  if (todayLog && todayLog.reviewed >= goal) return;

  const now = new Date();
  const [targetH, targetM] = (state.settings.reminderTime || '19:00').split(':').map(Number);
  const currentMins = now.getHours() * 60 + now.getMinutes();
  const targetMins = (targetH || 19) * 60 + (targetM || 0);

  if (currentMins >= targetMins) {
    state.settings.lastReminderDate = today;
    saveSettings(state.settings);
    sendDailyNotification(false);
  }
}

init();
