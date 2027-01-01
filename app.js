(() => {
  'use strict';

  const STORAGE_KEY_V2 = 'hanzi_deck_state_v2';
  const STORAGE_KEY_V1 = 'hanzi_deck_state_v1';
  const SUPABASE_URL = 'https://ywjspfayscbtystkgdxd.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_MQw6fDo4lJIeXUDPyfRKBA_oRWEK8_N';
  const USERNAME_DOMAIN = 'hanzi-deck-alpha.vercel.app';
  const CARDS = window.FLASHCARDS || [];
  const CATEGORIES = window.CATEGORIES || [];

  const sb = window.supabase
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY)
    : null;

  let currentUser = null;
  let syncTimer = null;
  let isSyncingCloud = false;
  let lastSyncedAt = null;

  const FILTER_LABELS = {
    unseen: 'Unseen (New)',
    review: 'Swiped Left (Review)',
    active: 'All Unmastered',
    saved: 'Saved / Favorites ★',
    known: 'Swiped Right (Known)',
    all: `All ${CARDS.length.toLocaleString()} Cards`,
  };

  // ==========================================================================
  // PERSISTENT USER STATE (SEPARATE STUDY PATHS FOR zh-en & en-zh)
  // ==========================================================================
  function createEmptyPath() {
    return {
      known: new Set(),
      review: new Set(),
      saved: new Set(),
    };
  }

  const state = {
    paths: {
      'zh-en': createEmptyPath(),
      'en-zh': createEmptyPath(),
    },
    showPinyin: true,
    autoPlay: false,
    mode: 'zh-en',      // 'zh-en' | 'en-zh'
    filter: 'unseen',   // 'unseen' | 'review' | 'active' | 'saved' | 'known' | 'all'
    topic: 'all',
  };

  function getPath(mode = state.mode) {
    return state.paths[mode] || state.paths['zh-en'];
  }

  function getPathLabel(mode = state.mode) {
    return mode === 'zh-en' ? 'Chinese → English' : 'English → Chinese';
  }

  function getPathShort(mode = state.mode) {
    return mode === 'zh-en' ? '中 → En' : 'En → 中';
  }

  function loadState() {
    try {
      const rawV2 = localStorage.getItem(STORAGE_KEY_V2);
      if (rawV2) {
        const parsed = JSON.parse(rawV2);
        for (const key of ['zh-en', 'en-zh']) {
          const p = parsed.paths && parsed.paths[key];
          if (p) {
            if (Array.isArray(p.known)) state.paths[key].known = new Set(p.known);
            if (Array.isArray(p.review)) state.paths[key].review = new Set(p.review);
            if (Array.isArray(p.saved)) state.paths[key].saved = new Set(p.saved);
          }
        }
        if (typeof parsed.showPinyin === 'boolean') state.showPinyin = parsed.showPinyin;
        if (typeof parsed.autoPlay === 'boolean') state.autoPlay = parsed.autoPlay;
        if (parsed.mode === 'zh-en' || parsed.mode === 'en-zh') state.mode = parsed.mode;
        return;
      }

      // Graceful migration from v1 into zh-en path
      const rawV1 = localStorage.getItem(STORAGE_KEY_V1);
      if (rawV1) {
        const parsed = JSON.parse(rawV1);
        if (Array.isArray(parsed.known)) state.paths['zh-en'].known = new Set(parsed.known);
        if (Array.isArray(parsed.review)) state.paths['zh-en'].review = new Set(parsed.review);
        if (Array.isArray(parsed.saved)) state.paths['zh-en'].saved = new Set(parsed.saved);
        if (typeof parsed.showPinyin === 'boolean') state.showPinyin = parsed.showPinyin;
        if (typeof parsed.autoPlay === 'boolean') state.autoPlay = parsed.autoPlay;
        saveState();
      }
    } catch (e) {
      console.warn('Could not load saved state:', e);
    }
  }

  function saveState(skipCloud = false) {
    try {
      localStorage.setItem(STORAGE_KEY_V2, JSON.stringify({
        paths: {
          'zh-en': {
            known: [...state.paths['zh-en'].known],
            review: [...state.paths['zh-en'].review],
            saved: [...state.paths['zh-en'].saved],
          },
          'en-zh': {
            known: [...state.paths['en-zh'].known],
            review: [...state.paths['en-zh'].review],
            saved: [...state.paths['en-zh'].saved],
          },
        },
        showPinyin: state.showPinyin,
        autoPlay: state.autoPlay,
        mode: state.mode,
      }));
    } catch (e) {
      console.warn('Could not save state:', e);
    }

    if (!skipCloud && currentUser && sb) {
      scheduleCloudPush();
    }
  }

  // ==========================================================================
  // SESSION STATE
  // ==========================================================================
  let deck = [];
  let currentIndex = 0;
  let isFlipped = false;
  let isAnimatingSwipe = false;
  let undoStack = []; // [{ card, index, mode, prevKnown, prevReview }]

  // Library modal state
  let libraryTab = 'all';
  let librarySearch = '';
  let libraryLimit = 100;

  // ==========================================================================
  // DOM ELEMENTS
  // ==========================================================================
  const $ = (id) => document.getElementById(id);

  const hubView = $('hub-view');
  const studyView = $('study-view');

  // Hub path cards
  const selectZhEn = $('select-zh-en');
  const selectEnZh = $('select-en-zh');
  const hubPathEyebrow = $('hub-path-eyebrow');

  // Hub elements
  const hubKnownCount = $('hub-known-count');
  const hubReviewCount = $('hub-review-count');
  const hubSavedCount = $('hub-saved-count');
  const hubUnseenCount = $('hub-unseen-count');
  const hubBarKnown = $('hub-bar-known');
  const hubBarReview = $('hub-bar-review');
  const hubProgressBar = $('hub-progress-bar');
  const hubFilterChips = $('hub-filter-chips');
  const hubTopicChips = $('hub-topic-chips');
  const hubMatchingCount = $('hub-matching-count');
  const hubResetReviewBtn = $('hub-reset-review-btn');
  const hubResetReviewCount = $('hub-reset-review-count');
  const launchPathBadge = $('launch-path-badge');
  const launchSummaryText = $('launch-summary-text');
  const startSessionBtn = $('start-session-btn');

  // Study elements
  const toggleZhEn = $('toggle-zh-en');
  const toggleEnZh = $('toggle-en-zh');
  const studyFilterSelect = $('study-filter-select');
  const studyTopicSelect = $('study-topic-select');
  const togglePinyinBtn = $('toggle-pinyin-btn');
  const toggleAutoplayBtn = $('toggle-autoplay-btn');
  const studyPathPill = $('study-path-pill');
  const sessionCounter = $('session-counter');
  const sessionBarFill = $('session-bar-fill');
  const studyKnownCount = $('study-known-count');
  const studyReviewCount = $('study-review-count');
  const studySavedCount = $('study-saved-count');

  const flashcardWrapper = $('flashcard-wrapper');
  const flashcard = $('flashcard');
  const stackBack1 = $('stack-back-1');
  const stackBack2 = $('stack-back-2');
  const stampKnown = $('stamp-known');
  const stampReview = $('stamp-review');

  const frontCat = $('front-cat');
  const frontId = $('front-id');
  const frontStatus = $('front-status');
  const frontStar = $('front-star');
  const frontBody = $('front-body');
  const frontHint = $('front-hint');

  const backCat = $('back-cat');
  const backId = $('back-id');
  const backStar = $('back-star');
  const backBody = $('back-body');

  const emptyState = $('empty-state');
  const emptyTitle = $('empty-title');
  const emptyDesc = $('empty-desc');
  const emptyReviewBtn = $('empty-review-btn');
  const emptyResetReviewBtn = $('empty-reset-review-btn');
  const actionDock = $('action-dock');

  const btnUndo = $('btn-undo');
  const btnLeft = $('btn-left');
  const btnFlip = $('btn-flip');
  const btnRight = $('btn-right');
  const btnSave = $('btn-save');

  // Library elements
  const libraryModal = $('library-modal');
  const librarySubtitle = $('library-subtitle');
  const libraryList = $('library-list');
  const librarySearchInput = $('library-search');
  const libraryTabs = $('library-tabs');
  const libraryCountLabel = $('library-count-label');
  const libraryLoadMore = $('library-load-more');
  const libResetReviewBtn = $('lib-reset-review-btn');

  const toastEl = $('toast');
  let toastTimer = null;

  // ==========================================================================
  // UTILITIES
  // ==========================================================================
  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function stripTones(str) {
    return str.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  }

  function formatId(id) {
    return '#' + String(id).padStart(4, '0');
  }

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.remove('show');
    }, 2200);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ==========================================================================
  // MANDARIN AUDIO ENGINE (Serverless MP3 TTS + Web Speech API fallback)
  // ==========================================================================
  let zhVoice = null;
  let currentAudio = null;
  let activeAudioBtn = null;
  const audioBlobCache = new Map();

  function pickChineseVoice() {
    if (!('speechSynthesis' in window)) return null;
    const voices = window.speechSynthesis.getVoices();
    if (!voices || !voices.length) return null;
    return (
      voices.find((v) => /zh[-_]CN/i.test(v.lang) && /natural|xiaoxiao|yunxi|google|tingting|huihui/i.test(v.name)) ||
      voices.find((v) => /zh[-_]CN/i.test(v.lang)) ||
      voices.find((v) => /^zh/i.test(v.lang)) ||
      null
    );
  }

  if ('speechSynthesis' in window) {
    zhVoice = pickChineseVoice();
    window.speechSynthesis.onvoiceschanged = () => {
      zhVoice = pickChineseVoice();
    };
  }

  function stopAudio() {
    if (currentAudio) {
      currentAudio.pause();
      currentAudio.currentTime = 0;
      currentAudio = null;
    }
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (activeAudioBtn) {
      activeAudioBtn.classList.remove('speaking');
      activeAudioBtn = null;
    }
    document.querySelectorAll('.audio-btn.speaking').forEach((b) => b.classList.remove('speaking'));
  }

  function speakViaWebSpeech(text, rate, btnEl) {
    if (!('speechSynthesis' in window)) {
      showToast('Audio unavailable offline.');
      return;
    }
    window.speechSynthesis.cancel();
    if (window.speechSynthesis.paused) window.speechSynthesis.resume();

    setTimeout(() => {
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'zh-CN';
      utter.rate = rate;
      if (!zhVoice) zhVoice = pickChineseVoice();
      if (zhVoice) utter.voice = zhVoice;

      if (btnEl) {
        activeAudioBtn = btnEl;
        btnEl.classList.add('speaking');
        utter.onend = () => btnEl.classList.remove('speaking');
        utter.onerror = () => btnEl.classList.remove('speaking');
      }
      window.speechSynthesis.speak(utter);
    }, 50);
  }

  async function speakChinese(text, rate = 1.0, btnEl = null) {
    stopAudio();

    if (btnEl) {
      activeAudioBtn = btnEl;
      btnEl.classList.add('speaking');
    }

    try {
      let blobUrl = audioBlobCache.get(text);
      if (!blobUrl) {
        const res = await fetch('/api/tts?q=' + encodeURIComponent(text));
        if (!res.ok) throw new Error('TTS HTTP ' + res.status);
        const blob = await res.blob();
        if (!blob || blob.size < 100) throw new Error('Empty audio');
        blobUrl = URL.createObjectURL(blob);
        audioBlobCache.set(text, blobUrl);
      }

      const audio = new Audio(blobUrl);
      audio.playbackRate = rate;
      currentAudio = audio;

      const clearSpeaking = () => {
        if (btnEl) btnEl.classList.remove('speaking');
        if (activeAudioBtn === btnEl) activeAudioBtn = null;
        if (currentAudio === audio) currentAudio = null;
      };

      audio.addEventListener('ended', clearSpeaking, { once: true });
      audio.addEventListener('error', () => {
        clearSpeaking();
        speakViaWebSpeech(text, rate, btnEl);
      }, { once: true });

      await audio.play();
    } catch (err) {
      if (btnEl) btnEl.classList.remove('speaking');
      speakViaWebSpeech(text, rate, btnEl);
    }
  }

  // ==========================================================================
  // FILTERING & COUNTS (SCOPED TO ACTIVE STUDY PATH)
  // ==========================================================================
  function getFilteredCards(filter = state.filter, topic = state.topic, mode = state.mode) {
    const p = getPath(mode);
    return CARDS.filter((c) => {
      if (topic !== 'all' && c.cat !== topic) return false;
      if (filter === 'unseen') return !p.known.has(c.id) && !p.review.has(c.id);
      if (filter === 'active') return !p.known.has(c.id);
      if (filter === 'review') return p.review.has(c.id);
      if (filter === 'saved') return p.saved.has(c.id);
      if (filter === 'known') return p.known.has(c.id);
      return true; // 'all'
    });
  }

  const TOPIC_ICONS = {
    'Greetings': '👋',
    'Animals': '🐾',
    'Food & Drink': '🍜',
    'Shopping & Money': '🛍️',
    'Travel & Directions': '🧭',
    'People & Family': '👨‍👩‍👧',
    'Daily Life': '☀️',
    'Time & Numbers': '⏰',
    'Feelings & Health': '💚',
    'Weather & Nature': '🌤️',
    'Home & Rooms': '🏠',
    'Body & Clothing': '👕',
    'Work & Study': '💼',
    'Hobbies & Skills': '🎨',
    'Colors & Descriptions': '🌈',
    'Questions': '❓',
    'Essentials': '✨',
  };

  function populateTopics() {
    const options = ['<option value="all">All ' + CATEGORIES.length + ' Topics</option>']
      .concat(CATEGORIES.map((cat) => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`))
      .join('');
    studyTopicSelect.innerHTML = options;
    renderHubTopicChips();
  }

  function renderHubTopicChips() {
    const statusFiltered = getFilteredCards(state.filter, 'all', state.mode);
    const countsByTopic = {};
    for (const c of statusFiltered) {
      countsByTopic[c.cat] = (countsByTopic[c.cat] || 0) + 1;
    }

    const allActive = state.topic === 'all' ? ' active' : '';
    let html = `
      <button class="topic-chip${allActive}" data-topic="all" type="button">
        <span>🌐 All Topics</span>
        <span class="topic-chip-count">${statusFiltered.length.toLocaleString()}</span>
      </button>
    `;

    for (const cat of CATEGORIES) {
      const cnt = countsByTopic[cat] || 0;
      const isActive = state.topic === cat ? ' active' : '';
      const isEmpty = cnt === 0 ? ' is-empty' : '';
      const icon = TOPIC_ICONS[cat] || '•';
      html += `
        <button class="topic-chip${isActive}${isEmpty}" data-topic="${escapeHtml(cat)}" type="button">
          <span>${icon} ${escapeHtml(cat)}</span>
          <span class="topic-chip-count">${cnt.toLocaleString()}</span>
        </button>
      `;
    }

    hubTopicChips.innerHTML = html;
  }

  function updateAllCounts() {
    const total = CARDS.length;
    const p = getPath(state.mode);
    const known = p.known.size;
    const review = p.review.size;
    const saved = p.saved.size;
    const active = total - known;
    const unseen = CARDS.reduce((acc, c) => acc + (!p.known.has(c.id) && !p.review.has(c.id) ? 1 : 0), 0);

    // Mini stats on both Step 1 path cards
    $('path-zh-known').textContent = state.paths['zh-en'].known.size.toLocaleString();
    $('path-zh-review').textContent = state.paths['zh-en'].review.size.toLocaleString();
    $('path-zh-saved').textContent = state.paths['zh-en'].saved.size.toLocaleString();

    $('path-en-known').textContent = state.paths['en-zh'].known.size.toLocaleString();
    $('path-en-review').textContent = state.paths['en-zh'].review.size.toLocaleString();
    $('path-en-saved').textContent = state.paths['en-zh'].saved.size.toLocaleString();

    // Active path visual selection on Step 1 cards
    selectZhEn.classList.toggle('active', state.mode === 'zh-en');
    selectZhEn.setAttribute('aria-pressed', String(state.mode === 'zh-en'));
    selectEnZh.classList.toggle('active', state.mode === 'en-zh');
    selectEnZh.setAttribute('aria-pressed', String(state.mode === 'en-zh'));

    // Hub progress card for active path
    hubPathEyebrow.textContent = `${getPathLabel(state.mode)} Progress`;
    hubKnownCount.textContent = known.toLocaleString();
    hubReviewCount.textContent = review.toLocaleString();
    hubSavedCount.textContent = saved.toLocaleString();
    hubUnseenCount.textContent = unseen.toLocaleString();
    hubBarKnown.style.width = `${(known / total) * 100}%`;
    hubBarReview.style.width = `${(review / total) * 100}%`;
    hubProgressBar.setAttribute('aria-valuenow', String(known));

    // Hub Reset Swiped Left button
    hubResetReviewCount.textContent = review.toLocaleString();
    hubResetReviewBtn.classList.toggle('hidden', review === 0);

    // Hub filter chip counts
    $('count-unseen').textContent = unseen.toLocaleString();
    $('count-active').textContent = active.toLocaleString();
    $('count-review').textContent = review.toLocaleString();
    $('count-saved').textContent = saved.toLocaleString();
    $('count-known').textContent = known.toLocaleString();
    $('count-all').textContent = total.toLocaleString();

    renderHubTopicChips();

    // Matching count & Launch summary bar
    const matching = getFilteredCards(state.filter, state.topic, state.mode).length;
    const topicLabel = state.topic === 'all' ? 'All Topics' : state.topic;
    const topicSuffix = state.topic === 'all' ? '' : ` in ${state.topic}`;
    hubMatchingCount.textContent = matching === 0
      ? `No cards match this filter${topicSuffix}`
      : `${matching.toLocaleString()} ${matching === 1 ? 'card' : 'cards'} ready to shuffle${topicSuffix}`;
    hubMatchingCount.style.color = matching === 0 ? 'var(--vermilion)' : 'var(--jade)';

    launchPathBadge.textContent = getPathShort(state.mode);
    launchPathBadge.classList.toggle('is-en-zh', state.mode === 'en-zh');
    launchSummaryText.textContent = `${FILTER_LABELS[state.filter]} · ${topicLabel} · ${matching.toLocaleString()} ${matching === 1 ? 'card' : 'cards'}`;
    startSessionBtn.textContent = matching > 0
      ? `Start ${getPathShort(state.mode)} (${matching.toLocaleString()}) →`
      : `Open ${getPathShort(state.mode)} →`;

    // Study view path indicator & mini stats
    studyPathPill.textContent = getPathShort(state.mode);
    studyPathPill.classList.toggle('is-en-zh', state.mode === 'en-zh');
    studyKnownCount.textContent = known.toLocaleString();
    studyReviewCount.textContent = review.toLocaleString();
    studySavedCount.textContent = saved.toLocaleString();

    // Library modal subtitle & reset review button
    librarySubtitle.textContent = `Managing progress for ${getPathLabel(state.mode)} path`;
    libResetReviewBtn.disabled = review === 0;
    libResetReviewBtn.textContent = `↺ Reset Swiped Left → Unseen (${review})`;
  }

  // ==========================================================================
  // RESET SWIPED LEFT -> UNSEEN (FOR ACTIVE PATH)
  // ==========================================================================
  function resetReviewToUnseen() {
    const p = getPath(state.mode);
    const count = p.review.size;
    if (count === 0) {
      showToast('No Swiped Left cards to reset.');
      return;
    }
    if (!confirm(`Move all ${count} Swiped Left card${count === 1 ? '' : 's'} in ${getPathLabel(state.mode)} back to Unseen (New)?`)) {
      return;
    }
    p.review.clear();
    saveState();
    updateAllCounts();
    if (!libraryModal.classList.contains('hidden')) renderLibrary();
    if (studyView.classList.contains('active')) {
      buildAndShuffleDeck();
    }
    showToast(`Moved ${count} card${count === 1 ? '' : 's'} back to Unseen`);
  }

  // ==========================================================================
  // VIEW NAVIGATION & SESSION START
  // ==========================================================================
  function showHub() {
    stopAudio();
    studyView.classList.remove('active');
    hubView.classList.add('active');
    syncHubControls();
    updateAllCounts();
  }

  function syncHubControls() {
    hubFilterChips.querySelectorAll('.filter-chip').forEach((chip) => {
      chip.classList.toggle('active', chip.dataset.filter === state.filter);
    });
    renderHubTopicChips();
  }

  function selectStudyPath(mode) {
    state.mode = mode;
    saveState();
    updateAllCounts();
  }

  function startSession(mode = state.mode) {
    state.mode = mode;
    saveState();
    hubView.classList.remove('active');
    studyView.classList.add('active');

    toggleZhEn.classList.toggle('active', state.mode === 'zh-en');
    toggleEnZh.classList.toggle('active', state.mode === 'en-zh');
    studyFilterSelect.value = state.filter;
    studyTopicSelect.value = state.topic;
    togglePinyinBtn.classList.toggle('active', state.showPinyin);
    toggleAutoplayBtn.classList.toggle('active', state.autoPlay);

    buildAndShuffleDeck();
  }

  function buildAndShuffleDeck() {
    stopAudio();
    const filtered = getFilteredCards(state.filter, state.topic, state.mode);
    deck = shuffle(filtered);
    currentIndex = 0;
    undoStack = [];
    isFlipped = false;
    isAnimatingSwipe = false;
    btnUndo.disabled = true;

    updateAllCounts();
    renderCurrentCard();
  }

  // ==========================================================================
  // CARD RENDERING
  // ==========================================================================
  function audioButtonsHtml(zhText) {
    const safe = escapeHtml(zhText);
    return `
      <div class="audio-controls">
        <button class="audio-btn" type="button" data-speak="${safe}" data-rate="1.0" title="Play Mandarin audio (A)">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>
          Listen
        </button>
        <button class="audio-btn audio-btn-slow" type="button" data-speak="${safe}" data-rate="0.65" title="Play slowly (0.65x)">
          0.6× Slow
        </button>
      </div>
    `;
  }

  function updateStarUI(card) {
    const p = getPath(state.mode);
    const isSaved = card ? p.saved.has(card.id) : false;
    frontStar.classList.toggle('saved', isSaved);
    backStar.classList.toggle('saved', isSaved);
    btnSave.classList.toggle('saved', isSaved);
  }

  function renderCurrentCard() {
    const p = getPath(state.mode);
    const remaining = deck.length - currentIndex;

    if (remaining <= 0) {
      flashcardWrapper.classList.add('hidden');
      stackBack1.classList.add('hidden');
      stackBack2.classList.add('hidden');
      emptyState.classList.remove('hidden');
      actionDock.classList.add('hidden');

      if (deck.length === 0) {
        emptyTitle.textContent = 'No Cards in This Filter';
        if (state.filter === 'review') {
          emptyDesc.textContent = `No Swiped Left cards in ${getPathLabel(state.mode)} yet. Cards you swipe left on will collect here for review.`;
        } else if (state.filter === 'saved') {
          emptyDesc.textContent = `Tap the star ★ on any card in ${getPathLabel(state.mode)} to save favorites for this path.`;
        } else if (state.filter === 'known') {
          emptyDesc.textContent = `Swipe right → on cards you know in ${getPathLabel(state.mode)} to mark them mastered.`;
        } else {
          emptyDesc.textContent = 'Every card in this filter is already seen or mastered! Try another filter or reset Swiped Left.';
        }
      } else {
        emptyTitle.textContent = 'Session Complete!';
        emptyDesc.textContent = `You finished all ${deck.length.toLocaleString()} shuffled cards in ${getPathLabel(state.mode)}.`;
      }

      emptyReviewBtn.classList.toggle('hidden', p.review.size === 0 || state.filter === 'review');
      emptyResetReviewBtn.classList.toggle('hidden', p.review.size === 0);
      sessionCounter.innerHTML = `Completed <strong>${deck.length.toLocaleString()}</strong> of <strong>${deck.length.toLocaleString()}</strong>`;
      sessionBarFill.style.width = deck.length > 0 ? '100%' : '0%';
      return;
    }

    emptyState.classList.add('hidden');
    flashcardWrapper.classList.remove('hidden', 'fly-left', 'fly-right', 'animating', 'dragging');
    actionDock.classList.remove('hidden');
    stackBack1.classList.toggle('hidden', remaining < 2);
    stackBack2.classList.toggle('hidden', remaining < 3);

    flashcardWrapper.style.transform = '';
    flashcardWrapper.style.opacity = '';
    stampKnown.style.opacity = '0';
    stampReview.style.opacity = '0';
    isFlipped = false;
    flashcard.classList.remove('flipped');

    const card = deck[currentIndex];

    sessionCounter.innerHTML = `Card <strong>${(currentIndex + 1).toLocaleString()}</strong> of <strong>${deck.length.toLocaleString()}</strong>`;
    sessionBarFill.style.width = `${(currentIndex / deck.length) * 100}%`;

    frontCat.textContent = card.cat;
    backCat.textContent = card.cat;
    frontId.textContent = formatId(card.id);
    backId.textContent = formatId(card.id);

    frontStatus.classList.add('hidden');
    frontStatus.classList.remove('is-review', 'is-known');
    if (p.review.has(card.id)) {
      frontStatus.textContent = 'Review Pile';
      frontStatus.classList.add('is-review');
      frontStatus.classList.remove('hidden');
    } else if (p.known.has(card.id)) {
      frontStatus.textContent = 'Known ✓';
      frontStatus.classList.add('is-known');
      frontStatus.classList.remove('hidden');
    }

    updateStarUI(card);

    const pinyinClass = state.showPinyin ? 'pinyin-main' : 'pinyin-main pinyin-hidden';

    if (state.mode === 'zh-en') {
      frontBody.innerHTML = `
        <div class="hanzi-main">${escapeHtml(card.zh)}</div>
        <div class="${pinyinClass}">${escapeHtml(card.py)}</div>
        ${audioButtonsHtml(card.zh)}
      `;
      frontHint.textContent = 'Tap card to reveal English meaning';

      backBody.innerHTML = `
        <div class="english-main">${escapeHtml(card.en)}</div>
        <div class="sub-reminder">
          <span class="rem-zh">${escapeHtml(card.zh)}</span>
          <span class="rem-py">${escapeHtml(card.py)}</span>
        </div>
        ${audioButtonsHtml(card.zh)}
      `;

      if (state.autoPlay) {
        setTimeout(() => speakChinese(card.zh, 1.0), 180);
      }
    } else {
      frontBody.innerHTML = `
        <div class="english-main">${escapeHtml(card.en)}</div>
      `;
      frontHint.textContent = 'Think of the Chinese, then tap to reveal';

      backBody.innerHTML = `
        <div class="hanzi-main">${escapeHtml(card.zh)}</div>
        <div class="${pinyinClass}">${escapeHtml(card.py)}</div>
        ${audioButtonsHtml(card.zh)}
        <div class="sub-reminder">
          <span class="rem-py">${escapeHtml(card.en)}</span>
        </div>
      `;
    }
  }

  // ==========================================================================
  // CARD ACTIONS: FLIP, SWIPE, SAVE, UNDO (SCOPED TO ACTIVE PATH)
  // ==========================================================================
  function flipCard() {
    if (isAnimatingSwipe || currentIndex >= deck.length) return;
    isFlipped = !isFlipped;
    flashcard.classList.toggle('flipped', isFlipped);

    if (isFlipped && state.mode === 'en-zh' && state.autoPlay) {
      const card = deck[currentIndex];
      if (card) setTimeout(() => speakChinese(card.zh, 1.0), 180);
    }
  }

  function commitSwipe(direction) {
    if (isAnimatingSwipe || currentIndex >= deck.length) return;
    isAnimatingSwipe = true;
    stopAudio();

    const p = getPath(state.mode);
    const card = deck[currentIndex];
    const prevKnown = p.known.has(card.id);
    const prevReview = p.review.has(card.id);

    undoStack.push({ card, index: currentIndex, mode: state.mode, prevKnown, prevReview });
    btnUndo.disabled = false;

    if (direction === 'right') {
      p.known.add(card.id);
      p.review.delete(card.id);
      stampKnown.style.opacity = '1';
      stampReview.style.opacity = '0';
      flashcardWrapper.classList.add('animating', 'fly-right');
    } else {
      p.review.add(card.id);
      p.known.delete(card.id);
      stampReview.style.opacity = '1';
      stampKnown.style.opacity = '0';
      flashcardWrapper.classList.add('animating', 'fly-left');
    }

    saveState();
    updateAllCounts();

    setTimeout(() => {
      currentIndex++;
      isAnimatingSwipe = false;
      renderCurrentCard();
    }, 310);
  }

  function undoLastSwipe() {
    if (isAnimatingSwipe || undoStack.length === 0) return;
    const last = undoStack.pop();
    const p = getPath(last.mode);

    if (last.prevKnown) p.known.add(last.card.id);
    else p.known.delete(last.card.id);

    if (last.prevReview) p.review.add(last.card.id);
    else p.review.delete(last.card.id);

    currentIndex = last.index;
    btnUndo.disabled = undoStack.length === 0;
    saveState();
    updateAllCounts();
    renderCurrentCard();
    showToast('Restored previous card');
  }

  function toggleSaveCurrent() {
    if (currentIndex >= deck.length) return;
    const p = getPath(state.mode);
    const card = deck[currentIndex];
    if (p.saved.has(card.id)) {
      p.saved.delete(card.id);
      showToast(`Removed from ${getPathShort(state.mode)} Saved`);
    } else {
      p.saved.add(card.id);
      showToast(`Saved to ${getPathShort(state.mode)} Favorites ★`);
    }
    saveState();
    updateStarUI(card);
    updateAllCounts();
  }

  // ==========================================================================
  // POINTER / TOUCH DRAG-TO-SWIPE PHYSICS
  // ==========================================================================
  let dragStartX = 0;
  let dragStartY = 0;
  let dragCurrentX = 0;
  let dragCurrentY = 0;
  let isPointerDown = false;
  let didDrag = false;
  const SWIPE_THRESHOLD = 95;

  function isInteractiveTarget(target) {
    return Boolean(target.closest('button'));
  }

  flashcardWrapper.addEventListener('pointerdown', (e) => {
    if (isAnimatingSwipe || currentIndex >= deck.length) return;
    if (isInteractiveTarget(e.target)) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    isPointerDown = true;
    didDrag = false;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragCurrentX = 0;
    dragCurrentY = 0;
    flashcardWrapper.classList.remove('animating');
    flashcardWrapper.classList.add('dragging');
    flashcardWrapper.setPointerCapture(e.pointerId);
  });

  flashcardWrapper.addEventListener('pointermove', (e) => {
    if (!isPointerDown) return;
    dragCurrentX = e.clientX - dragStartX;
    dragCurrentY = e.clientY - dragStartY;

    if (Math.abs(dragCurrentX) > 8 || Math.abs(dragCurrentY) > 8) {
      didDrag = true;
    }

    if (!didDrag) return;

    const rotate = Math.max(-18, Math.min(18, dragCurrentX * 0.055));
    flashcardWrapper.style.transform = `translate3d(${dragCurrentX}px, ${dragCurrentY * 0.25}px, 0) rotate(${rotate}deg)`;

    const progress = Math.min(1, Math.abs(dragCurrentX) / SWIPE_THRESHOLD);
    if (dragCurrentX > 15) {
      stampKnown.style.opacity = String(progress);
      stampReview.style.opacity = '0';
    } else if (dragCurrentX < -15) {
      stampReview.style.opacity = String(progress);
      stampKnown.style.opacity = '0';
    } else {
      stampKnown.style.opacity = '0';
      stampReview.style.opacity = '0';
    }
  });

  function finishPointer(e) {
    if (!isPointerDown) return;
    isPointerDown = false;
    flashcardWrapper.classList.remove('dragging');
    if (flashcardWrapper.hasPointerCapture(e.pointerId)) {
      flashcardWrapper.releasePointerCapture(e.pointerId);
    }

    if (!didDrag) {
      flipCard();
      return;
    }

    if (dragCurrentX >= SWIPE_THRESHOLD) {
      commitSwipe('right');
    } else if (dragCurrentX <= -SWIPE_THRESHOLD) {
      commitSwipe('left');
    } else {
      flashcardWrapper.classList.add('animating');
      flashcardWrapper.style.transform = '';
      stampKnown.style.opacity = '0';
      stampReview.style.opacity = '0';
    }
  }

  flashcardWrapper.addEventListener('pointerup', finishPointer);
  flashcardWrapper.addEventListener('pointercancel', finishPointer);

  flashcard.addEventListener('click', (e) => {
    const speakBtn = e.target.closest('[data-speak]');
    if (speakBtn) {
      e.stopPropagation();
      const text = speakBtn.dataset.speak;
      const rate = parseFloat(speakBtn.dataset.rate || '1.0');
      speakChinese(text, rate, speakBtn);
    }
  });

  frontStar.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSaveCurrent();
  });

  backStar.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSaveCurrent();
  });

  // ==========================================================================
  // LIBRARY MODAL (SCOPED TO ACTIVE STUDY PATH)
  // ==========================================================================
  function openLibrary() {
    libraryLimit = 100;
    libraryModal.classList.remove('hidden');
    updateAllCounts();
    renderLibrary();
    setTimeout(() => librarySearchInput.focus(), 60);
  }

  function closeLibrary() {
    libraryModal.classList.add('hidden');
  }

  function getLibraryFiltered() {
    const p = getPath(state.mode);
    const q = stripTones(librarySearch.trim());
    return CARDS.filter((c) => {
      if (libraryTab === 'review' && !p.review.has(c.id)) return false;
      if (libraryTab === 'saved' && !p.saved.has(c.id)) return false;
      if (libraryTab === 'known' && !p.known.has(c.id)) return false;
      if (libraryTab === 'unseen' && (p.known.has(c.id) || p.review.has(c.id))) return false;
      if (!q) return true;
      return (
        c.zh.includes(librarySearch.trim()) ||
        stripTones(c.py).includes(q) ||
        c.en.toLowerCase().includes(q) ||
        c.cat.toLowerCase().includes(q)
      );
    });
  }

  function renderLibrary() {
    const p = getPath(state.mode);
    const list = getLibraryFiltered();
    const visible = list.slice(0, libraryLimit);

    if (visible.length === 0) {
      libraryList.innerHTML = `<div style="padding: 40px 20px; text-align: center; color: var(--ink-muted);">No flashcards match your filter in ${escapeHtml(getPathLabel(state.mode))}.</div>`;
    } else {
      libraryList.innerHTML = visible.map((c) => {
        const isKnown = p.known.has(c.id);
        const isReview = p.review.has(c.id);
        const isSaved = p.saved.has(c.id);
        return `
          <div class="lib-row" data-id="${c.id}">
            <button class="lib-play" type="button" data-lib-speak="${escapeHtml(c.zh)}" title="Play audio">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
            </button>
            <div>
              <div class="lib-zh">${escapeHtml(c.zh)}</div>
              <div class="lib-py">${escapeHtml(c.py)}</div>
            </div>
            <div class="lib-en-col">
              <div class="lib-en">${escapeHtml(c.en)}</div>
              <div class="lib-cat">${escapeHtml(c.cat)} · ${formatId(c.id)}</div>
            </div>
            <div class="lib-actions">
              <button class="lib-mini-btn ${isReview ? 'active-review' : ''}" data-lib-action="review" data-id="${c.id}" type="button" title="Toggle Swiped Left (Review)">↺</button>
              <button class="lib-mini-btn ${isKnown ? 'active-known' : ''}" data-lib-action="known" data-id="${c.id}" type="button" title="Toggle Swiped Right (Known)">✓</button>
              <button class="lib-mini-btn ${isSaved ? 'active-saved' : ''}" data-lib-action="saved" data-id="${c.id}" type="button" title="Toggle Saved">★</button>
            </div>
          </div>
        `;
      }).join('');
    }

    libraryCountLabel.textContent = `Showing ${visible.length.toLocaleString()} of ${list.length.toLocaleString()}`;
    libraryLoadMore.classList.toggle('hidden', visible.length >= list.length);
  }

  libraryList.addEventListener('click', (e) => {
    const playBtn = e.target.closest('[data-lib-speak]');
    if (playBtn) {
      speakChinese(playBtn.dataset.libSpeak, 1.0);
      return;
    }

    const actionBtn = e.target.closest('[data-lib-action]');
    if (!actionBtn) return;
    const id = Number(actionBtn.dataset.id);
    const action = actionBtn.dataset.libAction;
    const p = getPath(state.mode);

    if (action === 'known') {
      if (p.known.has(id)) p.known.delete(id);
      else { p.known.add(id); p.review.delete(id); }
    } else if (action === 'review') {
      if (p.review.has(id)) p.review.delete(id);
      else { p.review.add(id); p.known.delete(id); }
    } else if (action === 'saved') {
      if (p.saved.has(id)) p.saved.delete(id);
      else p.saved.add(id);
    }

    saveState();
    updateAllCounts();
    renderLibrary();
    if (studyView.classList.contains('active') && currentIndex < deck.length) {
      updateStarUI(deck[currentIndex]);
    }
  });

  // ==========================================================================
  // EVENT LISTENERS
  // ==========================================================================
  // Step 1: Select study path
  selectZhEn.addEventListener('click', () => selectStudyPath('zh-en'));
  selectEnZh.addEventListener('click', () => selectStudyPath('en-zh'));

  // Step 2: Filter chips & Reset Swiped Left
  hubFilterChips.addEventListener('click', (e) => {
    const chip = e.target.closest('.filter-chip');
    if (!chip) return;
    state.filter = chip.dataset.filter;
    syncHubControls();
    updateAllCounts();
  });

  hubResetReviewBtn.addEventListener('click', resetReviewToUnseen);

  // Step 3: Subtopic chips & Start Studying
  hubTopicChips.addEventListener('click', (e) => {
    const chip = e.target.closest('.topic-chip');
    if (!chip) return;
    state.topic = chip.dataset.topic;
    updateAllCounts();
  });

  startSessionBtn.addEventListener('click', () => startSession(state.mode));

  // Study header controls (switching path rebuilds deck for THAT path's own progress!)
  $('back-hub-btn').addEventListener('click', showHub);

  toggleZhEn.addEventListener('click', () => {
    if (state.mode === 'zh-en') return;
    state.mode = 'zh-en';
    saveState();
    toggleZhEn.classList.add('active');
    toggleEnZh.classList.remove('active');
    buildAndShuffleDeck();
    showToast('Switched to Chinese → English path');
  });

  toggleEnZh.addEventListener('click', () => {
    if (state.mode === 'en-zh') return;
    state.mode = 'en-zh';
    saveState();
    toggleEnZh.classList.add('active');
    toggleZhEn.classList.remove('active');
    buildAndShuffleDeck();
    showToast('Switched to English → Chinese path');
  });

  studyFilterSelect.addEventListener('change', () => {
    state.filter = studyFilterSelect.value;
    buildAndShuffleDeck();
    showToast('Deck updated & shuffled');
  });

  studyTopicSelect.addEventListener('change', () => {
    state.topic = studyTopicSelect.value;
    buildAndShuffleDeck();
  });

  togglePinyinBtn.addEventListener('click', () => {
    state.showPinyin = !state.showPinyin;
    togglePinyinBtn.classList.toggle('active', state.showPinyin);
    saveState();
    document.querySelectorAll('.pinyin-main').forEach((el) => {
      el.classList.toggle('pinyin-hidden', !state.showPinyin);
    });
    showToast(state.showPinyin ? 'Pinyin shown' : 'Pinyin hidden');
  });

  toggleAutoplayBtn.addEventListener('click', () => {
    state.autoPlay = !state.autoPlay;
    toggleAutoplayBtn.classList.toggle('active', state.autoPlay);
    saveState();
    showToast(state.autoPlay ? 'Auto-audio ON' : 'Auto-audio OFF');
  });

  $('shuffle-btn').addEventListener('click', () => {
    buildAndShuffleDeck();
    showToast('Deck reshuffled randomly');
  });

  // Dock buttons
  btnUndo.addEventListener('click', undoLastSwipe);
  btnLeft.addEventListener('click', () => commitSwipe('left'));
  btnFlip.addEventListener('click', flipCard);
  btnRight.addEventListener('click', () => commitSwipe('right'));
  btnSave.addEventListener('click', toggleSaveCurrent);

  // Empty state buttons
  $('empty-reshuffle-btn').addEventListener('click', () => {
    buildAndShuffleDeck();
    showToast('Deck reshuffled');
  });

  emptyReviewBtn.addEventListener('click', () => {
    state.filter = 'review';
    studyFilterSelect.value = 'review';
    buildAndShuffleDeck();
  });

  emptyResetReviewBtn.addEventListener('click', resetReviewToUnseen);
  $('empty-home-btn').addEventListener('click', showHub);

  // Library modal events
  $('hub-browse-btn').addEventListener('click', openLibrary);
  $('study-browse-btn').addEventListener('click', openLibrary);
  $('close-library-btn').addEventListener('click', closeLibrary);
  $('library-backdrop').addEventListener('click', closeLibrary);
  libResetReviewBtn.addEventListener('click', resetReviewToUnseen);

  librarySearchInput.addEventListener('input', () => {
    librarySearch = librarySearchInput.value;
    libraryLimit = 100;
    renderLibrary();
  });

  libraryTabs.addEventListener('click', (e) => {
    const tab = e.target.closest('.lib-tab');
    if (!tab) return;
    libraryTab = tab.dataset.tab;
    libraryLimit = 100;
    libraryTabs.querySelectorAll('.lib-tab').forEach((t) => t.classList.toggle('active', t === tab));
    renderLibrary();
  });

  libraryLoadMore.addEventListener('click', () => {
    libraryLimit += 150;
    renderLibrary();
  });

  $('reset-progress-btn').addEventListener('click', () => {
    if (!confirm(`Reset ALL Known, Review, and Saved progress for ${getPathLabel(state.mode)}?`)) return;
    const p = getPath(state.mode);
    p.known.clear();
    p.review.clear();
    p.saved.clear();
    saveState();
    updateAllCounts();
    renderLibrary();
    if (studyView.classList.contains('active')) {
      buildAndShuffleDeck();
    }
    showToast(`${getPathLabel(state.mode)} progress reset`);
  });

  // Keyboard shortcuts inside Study View
  window.addEventListener('keydown', (e) => {
    if (!libraryModal.classList.contains('hidden')) {
      if (e.key === 'Escape') closeLibrary();
      return;
    }
    if (!studyView.classList.contains('active')) return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;

    if (e.code === 'Space') {
      e.preventDefault();
      flipCard();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      commitSwipe('left');
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      commitSwipe('right');
    } else if (e.key === 'a' || e.key === 'A') {
      e.preventDefault();
      if (currentIndex < deck.length) speakChinese(deck[currentIndex].zh, 1.0);
    } else if (e.key === 's' || e.key === 'S') {
      e.preventDefault();
      toggleSaveCurrent();
    } else if (e.key === 'z' || e.key === 'Z' || e.key === 'Backspace') {
      e.preventDefault();
      undoLastSwipe();
    }
  });

  // ==========================================================================
  // SUPABASE AUTH & CROSS-DEVICE CLOUD SYNC
  // ==========================================================================
  const authOpenBtn = $('auth-open-btn');
  const authBtnLabel = $('auth-btn-label');
  const studyAuthBtn = $('study-auth-btn');
  const authModal = $('auth-modal');
  const authBackdrop = $('auth-backdrop');
  const closeAuthBtn = $('close-auth-btn');
  const authLoginForm = $('auth-login-form');
  const authUsernameInput = $('auth-username');
  const authPasswordInput = $('auth-password');
  const authErrorEl = $('auth-error');
  const authSubmitBtn = $('auth-submit-btn');
  const authAccountPanel = $('auth-account-panel');
  const accountAvatar = $('account-avatar');
  const accountNameEl = $('account-name');
  const accountSyncStatus = $('account-sync-status');
  const authSyncNowBtn = $('auth-sync-now-btn');
  const authSignoutBtn = $('auth-signout-btn');

  function getDisplayUsername(user) {
    if (!user) return '';
    if (user.user_metadata && user.user_metadata.username) return user.user_metadata.username;
    if (user.email) return user.email.split('@')[0];
    return 'user';
  }

  function hasAnyLocalProgress() {
    return (
      state.paths['zh-en'].known.size > 0 ||
      state.paths['zh-en'].review.size > 0 ||
      state.paths['zh-en'].saved.size > 0 ||
      state.paths['en-zh'].known.size > 0 ||
      state.paths['en-zh'].review.size > 0 ||
      state.paths['en-zh'].saved.size > 0
    );
  }

  function hasAnyRowProgress(row) {
    if (!row) return false;
    return (
      (row.zh_en_known && row.zh_en_known.length > 0) ||
      (row.zh_en_review && row.zh_en_review.length > 0) ||
      (row.zh_en_saved && row.zh_en_saved.length > 0) ||
      (row.en_zh_known && row.en_zh_known.length > 0) ||
      (row.en_zh_review && row.en_zh_review.length > 0) ||
      (row.en_zh_saved && row.en_zh_saved.length > 0)
    );
  }

  function updateAuthUI() {
    if (currentUser) {
      const uname = getDisplayUsername(currentUser);
      authOpenBtn.classList.toggle('is-syncing', isSyncingCloud);
      authOpenBtn.classList.toggle('is-synced', !isSyncingCloud);
      authBtnLabel.textContent = isSyncingCloud ? 'Syncing...' : `Synced · ${uname}`;

      studyAuthBtn.classList.add('is-synced');
      studyAuthBtn.textContent = isSyncingCloud ? '☁ Syncing...' : `☁ ${uname}`;

      authLoginForm.classList.add('hidden');
      authAccountPanel.classList.remove('hidden');
      accountAvatar.textContent = uname.charAt(0).toUpperCase();
      accountNameEl.textContent = uname;
      accountSyncStatus.textContent = isSyncingCloud
        ? 'Syncing with Supabase...'
        : lastSyncedAt
          ? `Synced · ${lastSyncedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
          : 'Connected to Supabase';
    } else {
      authOpenBtn.classList.remove('is-synced', 'is-syncing');
      authBtnLabel.textContent = 'Sign In to Sync';
      studyAuthBtn.classList.remove('is-synced');
      studyAuthBtn.textContent = '☁ Sign In';

      authLoginForm.classList.remove('hidden');
      authAccountPanel.classList.add('hidden');
    }
  }

  function openAuthModal() {
    authErrorEl.classList.add('hidden');
    updateAuthUI();
    authModal.classList.remove('hidden');
    if (!currentUser) {
      setTimeout(() => authUsernameInput.focus(), 60);
    }
  }

  function closeAuthModal() {
    authModal.classList.add('hidden');
  }

  async function pushToCloud() {
    if (!sb || !currentUser) return false;
    isSyncingCloud = true;
    updateAuthUI();
    try {
      const payload = {
        user_id: currentUser.id,
        zh_en_known: [...state.paths['zh-en'].known],
        zh_en_review: [...state.paths['zh-en'].review],
        zh_en_saved: [...state.paths['zh-en'].saved],
        en_zh_known: [...state.paths['en-zh'].known],
        en_zh_review: [...state.paths['en-zh'].review],
        en_zh_saved: [...state.paths['en-zh'].saved],
        show_pinyin: state.showPinyin,
        auto_play: state.autoPlay,
        active_mode: state.mode,
        updated_at: new Date().toISOString(),
      };
      const { error } = await sb
        .from('hanzi_deck_progress')
        .upsert(payload, { onConflict: 'user_id' });
      if (error) throw error;
      lastSyncedAt = new Date();
      return true;
    } catch (err) {
      console.warn('Cloud sync push failed:', err);
      return false;
    } finally {
      isSyncingCloud = false;
      updateAuthUI();
    }
  }

  function scheduleCloudPush() {
    clearTimeout(syncTimer);
    isSyncingCloud = true;
    updateAuthUI();
    syncTimer = setTimeout(() => {
      pushToCloud();
    }, 350);
  }

  async function pullFromCloud(allowUploadIfCloudEmpty = false) {
    if (!sb || !currentUser) return;
    isSyncingCloud = true;
    updateAuthUI();
    try {
      const { data, error } = await sb
        .from('hanzi_deck_progress')
        .select('*')
        .eq('user_id', currentUser.id)
        .maybeSingle();

      if (error) throw error;

      if (data && hasAnyRowProgress(data)) {
        state.paths['zh-en'].known = new Set(data.zh_en_known || []);
        state.paths['zh-en'].review = new Set(data.zh_en_review || []);
        state.paths['zh-en'].saved = new Set(data.zh_en_saved || []);
        state.paths['en-zh'].known = new Set(data.en_zh_known || []);
        state.paths['en-zh'].review = new Set(data.en_zh_review || []);
        state.paths['en-zh'].saved = new Set(data.en_zh_saved || []);
        if (typeof data.show_pinyin === 'boolean') state.showPinyin = data.show_pinyin;
        if (typeof data.auto_play === 'boolean') state.autoPlay = data.auto_play;
        if (data.active_mode === 'zh-en' || data.active_mode === 'en-zh') state.mode = data.active_mode;

        saveState(true);
        syncHubControls();
        updateAllCounts();
        if (!libraryModal.classList.contains('hidden')) renderLibrary();
        if (studyView.classList.contains('active')) {
          toggleZhEn.classList.toggle('active', state.mode === 'zh-en');
          toggleEnZh.classList.toggle('active', state.mode === 'en-zh');
          togglePinyinBtn.classList.toggle('active', state.showPinyin);
          toggleAutoplayBtn.classList.toggle('active', state.autoPlay);
          buildAndShuffleDeck();
        }
        lastSyncedAt = new Date();
      } else if (allowUploadIfCloudEmpty && hasAnyLocalProgress()) {
        await pushToCloud();
      } else {
        lastSyncedAt = new Date();
      }
    } catch (err) {
      console.warn('Cloud sync pull failed:', err);
    } finally {
      isSyncingCloud = false;
      updateAuthUI();
    }
  }

  authOpenBtn.addEventListener('click', openAuthModal);
  studyAuthBtn.addEventListener('click', openAuthModal);
  closeAuthBtn.addEventListener('click', closeAuthModal);
  authBackdrop.addEventListener('click', closeAuthModal);

  authLoginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!sb) {
      authErrorEl.textContent = 'Cloud sync client failed to load. Please refresh.';
      authErrorEl.classList.remove('hidden');
      return;
    }

    const rawUser = authUsernameInput.value.trim();
    const password = authPasswordInput.value;
    const email = rawUser.includes('@') ? rawUser.toLowerCase() : `${rawUser.toLowerCase()}@${USERNAME_DOMAIN}`;

    authErrorEl.classList.add('hidden');
    authSubmitBtn.disabled = true;
    authSubmitBtn.textContent = 'Signing in...';

    try {
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
      currentUser = data.user;
      authPasswordInput.value = '';
      await pullFromCloud(true);
      updateAuthUI();
      closeAuthModal();
      showToast(`Signed in as ${getDisplayUsername(currentUser)} · Cloud Sync ON`);
    } catch (err) {
      authErrorEl.textContent = 'Invalid username or password.';
      authErrorEl.classList.remove('hidden');
    } finally {
      authSubmitBtn.disabled = false;
      authSubmitBtn.textContent = 'Sign In & Sync';
    }
  });

  authSyncNowBtn.addEventListener('click', async () => {
    await pullFromCloud(true);
    await pushToCloud();
    showToast('Progress synced with cloud');
  });

  authSignoutBtn.addEventListener('click', async () => {
    if (sb) await sb.auth.signOut();
    currentUser = null;
    lastSyncedAt = null;
    updateAuthUI();
    closeAuthModal();
    showToast('Signed out');
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && currentUser && !syncTimer) {
      pullFromCloud(false);
    }
  });

  async function initCloudAuth() {
    if (!sb) return;
    try {
      const { data } = await sb.auth.getSession();
      if (data && data.session && data.session.user) {
        currentUser = data.session.user;
        updateAuthUI();
        await pullFromCloud(true);
      } else {
        updateAuthUI();
      }
    } catch (err) {
      console.warn('Auth session check failed:', err);
    }
  }

  // ==========================================================================
  // PWA: SERVICE WORKER & ANDROID INSTALL PROMPT
  // ==========================================================================
  const installAppBtn = $('install-app-btn');
  let deferredInstallPrompt = null;

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch((err) => {
        console.warn('Service worker registration failed:', err);
      });
    });
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (installAppBtn) installAppBtn.classList.remove('hidden');
  });

  if (installAppBtn) {
    installAppBtn.addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      const { outcome } = await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      installAppBtn.classList.add('hidden');
      if (outcome === 'accepted') {
        showToast('Installing Hanzi Deck...');
      }
    });
  }

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    if (installAppBtn) installAppBtn.classList.add('hidden');
    showToast('Hanzi Deck installed!');
  });

  // ==========================================================================
  // INITIALIZE
  // ==========================================================================
  loadState();
  populateTopics();
  syncHubControls();
  updateAllCounts();
  initCloudAuth();
})();
