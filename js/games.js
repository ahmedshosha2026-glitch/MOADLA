// Word Challenge — All 5 Interactive Game Modes
import { escapeHtml, shuffle, speakWord, launchConfetti } from './ui.js';

function normalizeArabicAnswer(str = '') {
  return String(str)
    .replace(/[\u064B-\u065F\u0670]/g, '') // remove tashkeel
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[.,،؛؟!()\[\]{}"'`\-_/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function isArabicAnswerMatch(input, target) {
  const normIn = normalizeArabicAnswer(input);
  if (!normIn) return false;
  const variants = String(target)
    .split(/[/،,;|]/)
    .map((v) => normalizeArabicAnswer(v))
    .filter(Boolean);
  if (variants.includes(normIn)) return true;
  if (normalizeArabicAnswer(target) === normIn) return true;
  return false;
}

export class GameEngine {
  constructor({ root, hub, t, getLang, getTtsLang, onAnswer, onSessionEnd }) {
    this.root = root;
    this.hub = hub;
    this.t = t;
    this.getLang = getLang;
    this.getTtsLang = getTtsLang;
    this.onAnswer = onAnswer; // async ({ word, quality, xp })
    this.onSessionEnd = onSessionEnd; // async ({ correct, wrong, xp, mode })
    this.timerId = null;
    this.keyHandler = null;
    this.active = false;
  }

  destroy() {
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.keyHandler) {
      document.removeEventListener('keydown', this.keyHandler);
      this.keyHandler = null;
    }
    this.active = false;
  }

  exitToHub() {
    this.destroy();
    this.root.classList.add('hidden');
    this.root.innerHTML = '';
    this.hub.classList.remove('hidden');
  }

  start(mode, wordsPool, allCompleteWords, options = {}) {
    this.destroy();
    this.active = true;
    this.mode = mode;
    this.allComplete = allCompleteWords;
    this.options = options;
    this.lastPool = wordsPool;
    this.correct = 0;
    this.wrong = 0;
    this.xp = 0;

    this.hub.classList.add('hidden');
    this.root.classList.remove('hidden');

    if (mode === 'mcq') this.startMcq(wordsPool, false);
    else if (mode === 'speed') this.startMcq(wordsPool, true);
    else if (mode === 'match') this.startMatch(wordsPool);
    else if (mode === 'type') this.startType(wordsPool);
    else if (mode === 'flash') this.startFlashcards(wordsPool);
    else if (mode === 'dictation') this.startDictation(wordsPool);
  }

  renderShell({ title, progressText, timerHtml = '', bodyHtml }) {
    this.root.innerHTML = `
      <div class="arena">
        <div class="arena-header">
          <button class="btn btn-secondary btn-sm" id="arena-back-btn" type="button">← ${escapeHtml(this.t('backBtn'))}</button>
          <div class="arena-meta">
            <span>${escapeHtml(title)}</span>
            <span class="badge learning">${escapeHtml(progressText)}</span>
            ${timerHtml}
          </div>
        </div>
        ${bodyHtml}
      </div>
    `;
    this.root.querySelector('#arena-back-btn')?.addEventListener('click', () => this.exitToHub());
  }

  async finishSession(bonusXp = 0) {
    this.destroy();
    this.xp += bonusXp;
    const total = this.correct + this.wrong;
    const acc = total > 0 ? Math.round((this.correct / total) * 100) : 0;
    if (acc >= 80 && total > 0) launchConfetti();

    await this.onSessionEnd({
      mode: this.mode,
      correct: this.correct,
      wrong: this.wrong,
      xp: this.xp,
      bonusXp
    });

    const isAr = this.getLang() === 'ar';
    this.renderShell({
      title: this.t('gameCompleteTitle'),
      progressText: `${acc}%`,
      bodyHtml: `
        <div class="card summary-card">
          <div style="font-size:3rem;">${acc >= 80 ? '🏆' : acc >= 50 ? '👏' : '💪'}</div>
          <h2 style="font-size:1.35rem;font-weight:800;margin-top:6px;">${escapeHtml(this.t('gameCompleteTitle'))}</h2>
          <div class="summary-score">${acc}%</div>
          <div class="summary-stats">
            <div class="summary-pill"><span>${escapeHtml(this.t('correctAnswers'))}</span>${this.correct}</div>
            <div class="summary-pill"><span>${escapeHtml(this.t('wrongAnswers'))}</span>${this.wrong}</div>
            <div class="summary-pill"><span>XP</span>+${this.xp}</div>
          </div>
          <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
            <button class="btn btn-primary" id="summary-replay-btn" type="button">${escapeHtml(this.t('playAgainBtn'))}</button>
            <button class="btn btn-secondary" id="summary-done-btn" type="button">${isAr ? 'العودة للألعاب' : 'Back to Games'}</button>
          </div>
        </div>
      `
    });
    this.root.querySelector('#summary-done-btn')?.addEventListener('click', () => this.exitToHub());
    this.root.querySelector('#summary-replay-btn')?.addEventListener('click', () => {
      this.start(this.mode, this.lastPool || this.allComplete, this.allComplete, this.options);
    });
  }

  // 1 & 5: MCQ + Time Challenge
  startMcq(pool, isSpeed) {
    const keepOrder = Boolean(this.options?.preserveOrder);
    const maxCount = this.options?.limit || 12;
    const queue = isSpeed
      ? shuffle(pool)
      : (keepOrder ? [...pool].slice(0, maxCount) : shuffle(pool).slice(0, Math.min(maxCount, pool.length)));
    let idx = 0;
    let timeLeft = 60;
    let locked = false;

    const getTimerHtml = () =>
      isSpeed ? `<span class="timer-pill ${timeLeft <= 10 ? 'danger' : ''}" id="speed-timer">⏱️ ${timeLeft}s</span>` : '';

    if (isSpeed) {
      this.timerId = setInterval(() => {
        timeLeft -= 1;
        const el = this.root.querySelector('#speed-timer');
        if (el) {
          el.textContent = `⏱️ ${Math.max(0, timeLeft)}s`;
          if (timeLeft <= 10) el.classList.add('danger');
        }
        if (timeLeft <= 0) {
          const bonus = this.correct >= 8 ? 20 : this.correct >= 4 ? 10 : 0;
          this.finishSession(bonus);
        }
      }, 1000);
    }

    const renderQuestion = () => {
      if (!this.active) return;
      if (isSpeed && idx >= queue.length) {
        queue.push(...shuffle(pool));
      }
      if (!isSpeed && idx >= queue.length) {
        this.finishSession();
        return;
      }

      locked = false;
      const word = queue[idx];
      const distractors = shuffle(this.allComplete.filter((w) => w.id !== word.id && w.ar !== word.ar))
        .slice(0, 3)
        .map((w) => w.ar);
      const options = shuffle([word.ar, ...distractors]);
      const isAr = this.getLang() === 'ar';

      this.renderShell({
        title: isSpeed ? this.t('gameSpeedTitle') : this.t('gameMcqTitle'),
        progressText: isSpeed ? `${this.correct} ✓` : `${idx + 1} / ${queue.length}`,
        timerHtml: getTimerHtml(),
        bodyHtml: `
          <div class="question-card">
            <div class="question-prompt-label">${isAr ? 'اختر المعنى الصحيح للكلمة' : 'Choose the correct Arabic meaning'}</div>
            <div class="question-word en-text">
              <span>${escapeHtml(word.en)}</span>
              <button class="icon-btn sm" id="q-speak-btn" type="button" title="Listen">🔊</button>
            </div>
            ${word.example ? `<div class="question-example en-text">${escapeHtml(word.example)}</div>` : ''}
            <div class="options-grid">
              ${options
                .map(
                  (opt, oi) => `
                <button class="option-btn ar-text" data-opt="${escapeHtml(opt)}" type="button">
                  <span class="option-key">${oi + 1}</span>
                  <span>${escapeHtml(opt)}</span>
                </button>
              `
                )
                .join('')}
            </div>
          </div>
        `
      });

      this.root.querySelector('#q-speak-btn')?.addEventListener('click', () => speakWord(word.en, this.getTtsLang()));

      const handlePick = async (btn) => {
        if (locked) return;
        locked = true;
        const chosen = btn.getAttribute('data-opt');
        const isCorrect = chosen === word.ar;

        this.root.querySelectorAll('.option-btn').forEach((b) => {
          b.disabled = true;
          if (b.getAttribute('data-opt') === word.ar) b.classList.add('correct');
        });

        if (isCorrect) {
          btn.classList.add('correct');
          this.correct += 1;
          this.xp += 10;
          await this.onAnswer({ word, quality: 'easy', xp: 10 });
        } else {
          btn.classList.add('wrong');
          this.wrong += 1;
          await this.onAnswer({ word, quality: 'again', xp: 0 });
        }

        setTimeout(() => {
          idx += 1;
          renderQuestion();
        }, isSpeed ? 460 : 760);
      };

      this.root.querySelectorAll('.option-btn').forEach((btn) => {
        btn.addEventListener('click', () => handlePick(btn));
      });

      if (this.keyHandler) document.removeEventListener('keydown', this.keyHandler);
      this.keyHandler = (e) => {
        if (locked || e.target.tagName === 'INPUT') return;
        const num = Number(e.key);
        if (num >= 1 && num <= 4) {
          const btn = this.root.querySelectorAll('.option-btn')[num - 1];
          if (btn) handlePick(btn);
        }
      };
      document.addEventListener('keydown', this.keyHandler);
    };

    renderQuestion();
  }

  // 2: Matching Game
  startMatch(pool) {
    const batch = shuffle(pool).slice(0, Math.min(6, pool.length));
    const leftItems = shuffle(batch);
    const rightItems = shuffle(batch);
    let selectedEn = null;
    let selectedAr = null;
    const matchedIds = new Set();

    const renderBoard = () => {
      const isAr = this.getLang() === 'ar';
      this.renderShell({
        title: this.t('gameMatchTitle'),
        progressText: `${matchedIds.size} / ${batch.length}`,
        bodyHtml: `
          <div class="question-card">
            <div class="question-prompt-label">${isAr ? 'اضغط على الكلمة الإنجليزية ثم معناها العربي' : 'Tap an English word, then its Arabic meaning'}</div>
            <div class="match-grid">
              <div class="match-col">
                ${leftItems
                  .map((w) => {
                    const m = matchedIds.has(w.id);
                    const s = selectedEn === w.id;
                    return `<button class="match-tile en-text ${m ? 'matched' : ''} ${s ? 'selected' : ''}" data-en-id="${w.id}" ${m ? 'disabled' : ''} type="button">${escapeHtml(w.en)}</button>`;
                  })
                  .join('')}
              </div>
              <div class="match-col">
                ${rightItems
                  .map((w) => {
                    const m = matchedIds.has(w.id);
                    const s = selectedAr === w.id;
                    return `<button class="match-tile ar-text ${m ? 'matched' : ''} ${s ? 'selected' : ''}" data-ar-id="${w.id}" ${m ? 'disabled' : ''} type="button">${escapeHtml(w.ar)}</button>`;
                  })
                  .join('')}
              </div>
            </div>
          </div>
        `
      });

      const tryPair = async () => {
        if (!selectedEn || !selectedAr) return;
        const wordObj = batch.find((w) => w.id === selectedEn);
        if (selectedEn === selectedAr) {
          matchedIds.add(selectedEn);
          this.correct += 1;
          this.xp += 12;
          await this.onAnswer({ word: wordObj, quality: 'easy', xp: 12 });
          selectedEn = null;
          selectedAr = null;
          if (matchedIds.size === batch.length) {
            setTimeout(() => this.finishSession(), 400);
          } else {
            renderBoard();
          }
        } else {
          const enBtn = this.root.querySelector(`[data-en-id="${selectedEn}"]`);
          const arBtn = this.root.querySelector(`[data-ar-id="${selectedAr}"]`);
          enBtn?.classList.add('wrong');
          arBtn?.classList.add('wrong');
          this.wrong += 1;
          await this.onAnswer({ word: wordObj, quality: 'again', xp: 0 });
          selectedEn = null;
          selectedAr = null;
          setTimeout(() => renderBoard(), 450);
        }
      };

      this.root.querySelectorAll('[data-en-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-en-id');
          selectedEn = selectedEn === id ? null : id;
          const w = batch.find((x) => x.id === id);
          if (w) speakWord(w.en, this.getTtsLang());
          renderBoard();
          tryPair();
        });
      });

      this.root.querySelectorAll('[data-ar-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-ar-id');
          selectedAr = selectedAr === id ? null : id;
          renderBoard();
          tryPair();
        });
      });
    };

    renderBoard();
  }

  // 3: Type Meaning
  startType(pool) {
    const queue = shuffle(pool).slice(0, Math.min(10, pool.length));
    let idx = 0;

    const renderQ = () => {
      if (idx >= queue.length) {
        this.finishSession();
        return;
      }
      const word = queue[idx];
      const isAr = this.getLang() === 'ar';
      this.renderShell({
        title: this.t('gameTypeTitle'),
        progressText: `${idx + 1} / ${queue.length}`,
        bodyHtml: `
          <div class="question-card">
            <div class="question-prompt-label">${isAr ? 'اكتب المعنى بالعربية' : 'Type the Arabic meaning'}</div>
            <div class="question-word en-text">
              <span>${escapeHtml(word.en)}</span>
              <button class="icon-btn sm" id="type-speak-btn" type="button">🔊</button>
            </div>
            ${word.example ? `<div class="question-example en-text">${escapeHtml(word.example)}</div>` : ''}
            <form class="type-form" id="type-answer-form">
              <input class="input ar-text" id="type-answer-input" placeholder="${isAr ? 'اكتب الترجمة هنا...' : 'Type meaning here...'}" autocomplete="off" required />
              <button class="btn btn-primary" type="submit">${escapeHtml(this.t('checkBtn'))}</button>
            </form>
            <div id="type-feedback-area"></div>
          </div>
        `
      });

      const input = this.root.querySelector('#type-answer-input');
      input?.focus();
      this.root.querySelector('#type-speak-btn')?.addEventListener('click', () => speakWord(word.en, this.getTtsLang()));

      this.root.querySelector('#type-answer-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const val = input.value.trim();
        if (!val) return;
        const ok = isArabicAnswerMatch(val, word.ar);
        const fb = this.root.querySelector('#type-feedback-area');
        input.disabled = true;
        e.target.querySelector('button[type="submit"]').disabled = true;

        if (ok) {
          this.correct += 1;
          this.xp += 15;
          await this.onAnswer({ word, quality: 'easy', xp: 15 });
          fb.innerHTML = `<div class="type-feedback correct">✅ ${isAr ? 'إجابة صحيحة! أحسنت' : 'Correct! Well done'} — <span class="ar-text">${escapeHtml(word.ar)}</span></div>`;
        } else {
          this.wrong += 1;
          await this.onAnswer({ word, quality: 'again', xp: 0 });
          fb.innerHTML = `<div class="type-feedback wrong">❌ ${isAr ? 'الإجابة الصحيحة:' : 'Correct answer:'} <span class="ar-text">${escapeHtml(word.ar)}</span></div>`;
        }

        const nextBtn = document.createElement('button');
        nextBtn.className = 'btn btn-primary btn-sm';
        nextBtn.style.marginTop = '12px';
        nextBtn.textContent = idx + 1 === queue.length ? this.t('finishBtn') : this.t('nextBtn');
        nextBtn.addEventListener('click', () => {
          idx += 1;
          renderQ();
        });
        fb.appendChild(nextBtn);
        nextBtn.focus();
      });
    };

    renderQ();
  }

  // 4: Flashcards 3D
  startFlashcards(pool) {
    const keepOrder = Boolean(this.options?.preserveOrder);
    const maxCount = this.options?.limit || 15;
    const queue = keepOrder
      ? [...pool].slice(0, maxCount)
      : shuffle(pool).slice(0, Math.min(maxCount, pool.length));
    let idx = 0;

    const renderCard = () => {
      if (idx >= queue.length) {
        this.finishSession();
        return;
      }
      const word = queue[idx];
      let flipped = false;

      this.renderShell({
        title: this.t('gameFlashTitle'),
        progressText: `${idx + 1} / ${queue.length}`,
        bodyHtml: `
          <div class="flashcard-stage">
            <div class="flashcard" id="active-flashcard" tabindex="0">
              <div class="flashcard-face flashcard-front">
                <div class="badge group">${escapeHtml(word.group)}</div>
                <div class="question-word en-text">
                  <span>${escapeHtml(word.en)}</span>
                  <button class="icon-btn sm" id="fc-speak-btn" type="button">🔊</button>
                </div>
                <div class="flashcard-hint">${escapeHtml(this.t('flipHint'))}</div>
              </div>
              <div class="flashcard-face flashcard-back">
                <div class="question-word ar-text">${escapeHtml(word.ar)}</div>
                ${word.example ? `<div class="question-example en-text" style="margin-bottom:0;">${escapeHtml(word.example)}</div>` : ''}
                ${word.note ? `<div class="muted" style="font-size:0.84rem;">${escapeHtml(word.note)}</div>` : ''}
              </div>
            </div>
          </div>
          <div class="srs-rating-row" id="fc-rating-row">
            <button class="btn btn-danger" data-rate="again" type="button">${escapeHtml(this.t('rateAgain'))}</button>
            <button class="btn btn-warning" data-rate="hard" type="button">${escapeHtml(this.t('rateHard'))}</button>
            <button class="btn btn-success" data-rate="easy" type="button">${escapeHtml(this.t('rateEasy'))}</button>
          </div>
        `
      });

      const cardEl = this.root.querySelector('#active-flashcard');
      const flip = () => {
        flipped = !flipped;
        cardEl.classList.toggle('flipped', flipped);
      };

      cardEl.addEventListener('click', (e) => {
        if (e.target.closest('#fc-speak-btn')) return;
        flip();
      });

      this.root.querySelector('#fc-speak-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        speakWord(word.en, this.getTtsLang());
      });

      this.root.querySelectorAll('[data-rate]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const quality = btn.getAttribute('data-rate');
          if (quality === 'again') {
            this.wrong += 1;
            await this.onAnswer({ word, quality: 'again', xp: 0 });
          } else if (quality === 'hard') {
            this.correct += 1;
            this.xp += 6;
            await this.onAnswer({ word, quality: 'hard', xp: 6 });
          } else {
            this.correct += 1;
            this.xp += 8;
            await this.onAnswer({ word, quality: 'easy', xp: 8 });
          }
          idx += 1;
          renderCard();
        });
      });

      if (this.keyHandler) document.removeEventListener('keydown', this.keyHandler);
      this.keyHandler = (e) => {
        if (e.code === 'Space') {
          e.preventDefault();
          flip();
        }
      };
      document.addEventListener('keydown', this.keyHandler);
    };

    renderCard();
  }

  // 6: Dictation (Listen & Spell English word)
  startDictation(pool) {
    const queue = shuffle(pool).slice(0, Math.min(12, pool.length));
    let idx = 0;

    const speakSlow = (text) => {
      if (!text || !('speechSynthesis' in window)) return;
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = this.getTtsLang();
        u.rate = 0.58;
        window.speechSynthesis.speak(u);
      } catch {
        // ignore
      }
    };

    const renderDiff = (typed, target) => {
      const a = typed.trim().toLowerCase();
      const b = target.trim();
      let html = '';
      for (let i = 0; i < b.length; i++) {
        const match = a[i] && a[i] === b[i].toLowerCase();
        html += `<span class="${match ? 'ok' : 'bad'}">${escapeHtml(b[i])}</span>`;
      }
      return `<div class="spelling-diff">${html}</div>`;
    };

    const renderQ = () => {
      if (idx >= queue.length) {
        this.finishSession();
        return;
      }
      const word = queue[idx];
      const isAr = this.getLang() === 'ar';

      this.renderShell({
        title: this.t('gameDictTitle'),
        progressText: `${idx + 1} / ${queue.length}`,
        bodyHtml: `
          <div class="question-card">
            <div class="question-prompt-label">${isAr ? 'استمع إلى الكلمة ثم اكتبها بالإنجليزية بشكل صحيح' : 'Listen to the word and type its English spelling'}</div>
            <div class="dict-audio-controls">
              <button class="btn btn-primary" id="dict-listen-btn" type="button">🔊 ${escapeHtml(this.t('dictListenBtn'))}</button>
              <button class="btn btn-secondary" id="dict-slow-btn" type="button">🐢 ${escapeHtml(this.t('dictSlowBtn'))}</button>
              <button class="btn btn-ghost btn-sm" id="dict-hint-btn" type="button">💡 ${escapeHtml(this.t('dictHintBtn'))}</button>
            </div>
            <div id="dict-hint-area"></div>
            <form class="type-form" id="dict-form">
              <input class="input en-text" id="dict-input" placeholder="${escapeHtml(this.t('dictPlaceholder'))}" autocomplete="off" spellcheck="false" autocapitalize="off" required />
              <button class="btn btn-primary" type="submit">${escapeHtml(this.t('checkBtn'))}</button>
            </form>
            <div id="dict-feedback-area"></div>
          </div>
        `
      });

      const input = this.root.querySelector('#dict-input');
      input?.focus();
      setTimeout(() => speakWord(word.en, this.getTtsLang()), 180);

      this.root.querySelector('#dict-listen-btn')?.addEventListener('click', () => {
        speakWord(word.en, this.getTtsLang());
        input?.focus();
      });
      this.root.querySelector('#dict-slow-btn')?.addEventListener('click', () => {
        speakSlow(word.en);
        input?.focus();
      });
      this.root.querySelector('#dict-hint-btn')?.addEventListener('click', () => {
        const hintArea = this.root.querySelector('#dict-hint-area');
        if (hintArea) {
          hintArea.innerHTML = `<div class="dict-hint-box ar-text">${escapeHtml(word.ar)}</div>`;
        }
        input?.focus();
      });

      this.root.querySelector('#dict-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const typed = input.value.trim();
        if (!typed) return;
        const ok = typed.replace(/\s+/g, ' ').toLowerCase() === word.en.trim().replace(/\s+/g, ' ').toLowerCase();
        const fb = this.root.querySelector('#dict-feedback-area');
        input.disabled = true;
        e.target.querySelector('button[type="submit"]').disabled = true;

        if (ok) {
          this.correct += 1;
          this.xp += 18;
          await this.onAnswer({ word, quality: 'easy', xp: 18 });
          fb.innerHTML = `
            <div class="type-feedback correct">
              ✅ ${isAr ? 'إملاء صحيح ممتاز!' : 'Perfect spelling!'} — <span class="en-text">${escapeHtml(word.en)}</span> (<span class="ar-text">${escapeHtml(word.ar)}</span>)
            </div>
          `;
        } else {
          this.wrong += 1;
          await this.onAnswer({ word, quality: 'again', xp: 0 });
          fb.innerHTML = `
            <div class="type-feedback wrong">
              ❌ ${isAr ? 'الإملاء الصحيح:' : 'Correct spelling:'}
              ${renderDiff(typed, word.en)}
              <div style="margin-top:6px;font-size:0.88rem;" class="ar-text">${escapeHtml(word.ar)}</div>
            </div>
          `;
        }

        const nextBtn = document.createElement('button');
        nextBtn.className = 'btn btn-primary btn-sm';
        nextBtn.style.marginTop = '12px';
        nextBtn.textContent = idx + 1 === queue.length ? this.t('finishBtn') : this.t('nextBtn');
        nextBtn.addEventListener('click', () => {
          idx += 1;
          renderQ();
        });
        fb.appendChild(nextBtn);
        nextBtn.focus();
      });
    };

    renderQ();
  }
}
