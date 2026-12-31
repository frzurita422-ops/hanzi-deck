(() => {
  'use strict';

  const STORAGE_KEY = 'hanzi_deck_state_v1';
  const CARDS = window.FLASHCARDS || [];
  const CATEGORIES = window.CATEGORIES || [];

  // ==========================================================================
  // PERSISTENT USER STATE
  // ==========================================================================
  const state = {
    known: new Set(),
    review: new Set(),
    saved: new Set(),
    showPinyin: true,
    autoPlay: false,
    mode: 'zh-en',      // 'zh-en' | 'en-zh'
    filter: 'unseen',   // 'unseen' | 'review' | 'active' | 'saved' | 'known' | 'all'
    topic: 'all',
  };

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.known)) state.known = new Set(parsed.known);
      if (Array.isArray(parsed.review)) state.review = new Set(parsed.review);
      if (Array.isArray(parsed.saved)) state.saved = new Set(parsed.saved);
      if (typeof parsed.showPinyin === 'boolean') state.showPinyin = parsed.showPinyin;
      if (typeof parsed.autoPlay === 'boolean') state.autoPlay = parsed.autoPlay;
    } catch (e) {
      console.warn('Could not load saved state:', e);
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        known: [...state.known],
        review: [...state.review],
        saved: [...state.saved],
        showPinyin: state.showPinyin,
        autoPlay: state.autoPlay,
      }));
    } catch (e) {
      console.warn('Could not save state:', e);
    }
  }

  // ==========================================================================
  // SESSION STATE
  // ==========================================================================
  let deck = [];          // Shuffled array of cards for current session
  let currentIndex = 0;   // Index of active card in `deck`
  let isFlipped = false;
  let isAnimatingSwipe = false;
  let undoStack = [];     // [{ card, index, prevKnown, prevReview }]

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

  // Study elements
  const toggleZhEn = $('toggle-zh-en');
  const toggleEnZh = $('toggle-en-zh');
  const studyFilterSelect = $('study-filter-select');
  const studyTopicSelect = $('study-topic-select');
  const togglePinyinBtn = $('toggle-pinyin-btn');
  const toggleAutoplayBtn = $('toggle-autoplay-btn');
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
  const actionDock = $('action-dock');

  const btnUndo = $('btn-undo');
  const btnLeft = $('btn-left');
  const btnFlip = $('btn-flip');
  const btnRight = $('btn-right');
  const btnSave = $('btn-save');

  // Library elements
  const libraryModal = $('library-modal');
  const libraryList = $('library-list');
  const librarySearchInput = $('library-search');
  const libraryTabs = $('library-tabs');
  const libraryCountLabel = $('library-count-label');
  const libraryLoadMore = $('library-load-more');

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
    }, 2000);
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

    // Try real Mandarin MP3 via /api/tts first (works in all browsers & OSes)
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
  // FILTERING & COUNTS
  // ==========================================================================
  function getFilteredCards(filter = state.filter, topic = state.topic) {
    return CARDS.filter((c) => {
      if (topic !== 'all' && c.cat !== topic) return false;
      if (filter === 'unseen') return !state.known.has(c.id) && !state.review.has(c.id);
      if (filter === 'active') return !state.known.has(c.id);
      if (filter === 'review') return state.review.has(c.id);
      if (filter === 'saved') return state.saved.has(c.id);
      if (filter === 'known') return state.known.has(c.id);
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
    const statusFiltered = getFilteredCards(state.filter, 'all');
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
    const known = state.known.size;
    const review = state.review.size;
    const saved = state.saved.size;
    const active = total - known;
    const unseen = CARDS.reduce((acc, c) => acc + (!state.known.has(c.id) && !state.review.has(c.id) ? 1 : 0), 0);

    // Hub progress card
    hubKnownCount.textContent = known.toLocaleString();
    hubReviewCount.textContent = review.toLocaleString();
    hubSavedCount.textContent = saved.toLocaleString();
    hubUnseenCount.textContent = unseen.toLocaleString();
    hubBarKnown.style.width = `${(known / total) * 100}%`;
    hubBarReview.style.width = `${(review / total) * 100}%`;
    hubProgressBar.setAttribute('aria-valuenow', String(known));

    // Hub filter chip counts
    $('count-unseen').textContent = unseen.toLocaleString();
    $('count-active').textContent = active.toLocaleString();
    $('count-review').textContent = review.toLocaleString();
    $('count-saved').textContent = saved.toLocaleString();
    $('count-known').textContent = known.toLocaleString();
    $('count-all').textContent = total.toLocaleString();

    renderHubTopicChips();

    // Matching count for current Hub filter + topic
    const matching = getFilteredCards(state.filter, state.topic).length;
    const topicLabel = state.topic === 'all' ? '' : ` in ${state.topic}`;
    hubMatchingCount.textContent = matching === 0
      ? `No cards match this filter${topicLabel}`
      : `${matching.toLocaleString()} ${matching === 1 ? 'card' : 'cards'} ready to shuffle${topicLabel}`;
    hubMatchingCount.style.color = matching === 0 ? 'var(--vermilion)' : 'var(--jade)';

    // Study view mini stats
    studyKnownCount.textContent = known;
    studyReviewCount.textContent = review;
    studySavedCount.textContent = saved;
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

  function startSession(mode = state.mode) {
    state.mode = mode;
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
    const filtered = getFilteredCards(state.filter, state.topic);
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
        <button class="audio-btn" type="button" data-speak="${safe}" data-rate="0.95" title="Play Mandarin audio (A)">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>
          Listen
        </button>
        <button class="audio-btn audio-btn-slow" type="button" data-speak="${safe}" data-rate="0.62" title="Play slowly (0.6x)">
          0.6× Slow
        </button>
      </div>
    `;
  }

  function updateStarUI(card) {
    const isSaved = card ? state.saved.has(card.id) : false;
    frontStar.classList.toggle('saved', isSaved);
    backStar.classList.toggle('saved', isSaved);
    btnSave.classList.toggle('saved', isSaved);
  }

  function renderCurrentCard() {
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
          emptyDesc.textContent = 'You haven\'t swiped any cards left yet. Cards you don\'t know yet will collect here for practice.';
        } else if (state.filter === 'saved') {
          emptyDesc.textContent = 'Tap the star ★ on any flashcard to save your favorites here.';
        } else if (state.filter === 'known') {
          emptyDesc.textContent = 'Swipe right → on cards you already know to mark them mastered.';
        } else {
          emptyDesc.textContent = 'Every card in this topic is already mastered! Try another filter or topic.';
        }
      } else {
        emptyTitle.textContent = 'Session Complete!';
        emptyDesc.textContent = `You finished all ${deck.length} shuffled cards in this set.`;
      }

      emptyReviewBtn.classList.toggle('hidden', state.review.size === 0 || state.filter === 'review');
      sessionCounter.innerHTML = `Completed <strong>${deck.length}</strong> of <strong>${deck.length}</strong>`;
      sessionBarFill.style.width = deck.length > 0 ? '100%' : '0%';
      return;
    }

    // Show card stage
    emptyState.classList.add('hidden');
    flashcardWrapper.classList.remove('hidden', 'fly-left', 'fly-right', 'animating', 'dragging');
    actionDock.classList.remove('hidden');
    stackBack1.classList.toggle('hidden', remaining < 2);
    stackBack2.classList.toggle('hidden', remaining < 3);

    // Reset transform & flip
    flashcardWrapper.style.transform = '';
    flashcardWrapper.style.opacity = '';
    stampKnown.style.opacity = '0';
    stampReview.style.opacity = '0';
    isFlipped = false;
    flashcard.classList.remove('flipped');

    const card = deck[currentIndex];

    // Session bar
    sessionCounter.innerHTML = `Card <strong>${currentIndex + 1}</strong> of <strong>${deck.length}</strong>`;
    sessionBarFill.style.width = `${(currentIndex / deck.length) * 100}%`;

    // Badges
    frontCat.textContent = card.cat;
    backCat.textContent = card.cat;
    frontId.textContent = formatId(card.id);
    backId.textContent = formatId(card.id);

    frontStatus.classList.add('hidden');
    frontStatus.classList.remove('is-review', 'is-known');
    if (state.review.has(card.id)) {
      frontStatus.textContent = 'Review Pile';
      frontStatus.classList.add('is-review');
      frontStatus.classList.remove('hidden');
    } else if (state.known.has(card.id)) {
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
        setTimeout(() => speakChinese(card.zh, 0.95), 180);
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
  // CARD ACTIONS: FLIP, SWIPE, SAVE, UNDO
  // ==========================================================================
  function flipCard() {
    if (isAnimatingSwipe || currentIndex >= deck.length) return;
    isFlipped = !isFlipped;
    flashcard.classList.toggle('flipped', isFlipped);

    // In English -> Chinese mode, auto-play audio when flipping to reveal Chinese
    if (isFlipped && state.mode === 'en-zh' && state.autoPlay) {
      const card = deck[currentIndex];
      if (card) setTimeout(() => speakChinese(card.zh, 0.95), 180);
    }
  }

  function commitSwipe(direction) {
    if (isAnimatingSwipe || currentIndex >= deck.length) return;
    isAnimatingSwipe = true;
    stopAudio();

    const card = deck[currentIndex];
    const prevKnown = state.known.has(card.id);
    const prevReview = state.review.has(card.id);

    undoStack.push({ card, index: currentIndex, prevKnown, prevReview });
    btnUndo.disabled = false;

    if (direction === 'right') {
      state.known.add(card.id);
      state.review.delete(card.id);
      stampKnown.style.opacity = '1';
      stampReview.style.opacity = '0';
      flashcardWrapper.classList.add('animating', 'fly-right');
    } else {
      state.review.add(card.id);
      state.known.delete(card.id);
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
    if (last.prevKnown) state.known.add(last.card.id);
    else state.known.delete(last.card.id);

    if (last.prevReview) state.review.add(last.card.id);
    else state.review.delete(last.card.id);

    currentIndex = last.index;
    btnUndo.disabled = undoStack.length === 0;
    saveState();
    updateAllCounts();
    renderCurrentCard();
    showToast('Restored previous card');
  }

  function toggleSaveCurrent() {
    if (currentIndex >= deck.length) return;
    const card = deck[currentIndex];
    if (state.saved.has(card.id)) {
      state.saved.delete(card.id);
      showToast('Removed from Saved');
    } else {
      state.saved.add(card.id);
      showToast('Saved to Favorites ★');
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
      // Clean click/tap -> flip card!
      flipCard();
      return;
    }

    if (dragCurrentX >= SWIPE_THRESHOLD) {
      commitSwipe('right');
    } else if (dragCurrentX <= -SWIPE_THRESHOLD) {
      commitSwipe('left');
    } else {
      // Snap back
      flashcardWrapper.classList.add('animating');
      flashcardWrapper.style.transform = '';
      stampKnown.style.opacity = '0';
      stampReview.style.opacity = '0';
    }
  }

  flashcardWrapper.addEventListener('pointerup', finishPointer);
  flashcardWrapper.addEventListener('pointercancel', finishPointer);

  // Delegate audio button clicks inside card faces
  flashcard.addEventListener('click', (e) => {
    const speakBtn = e.target.closest('[data-speak]');
    if (speakBtn) {
      e.stopPropagation();
      const text = speakBtn.dataset.speak;
      const rate = parseFloat(speakBtn.dataset.rate || '0.95');
      speakChinese(text, rate, speakBtn);
    }
  });

  // Star buttons on front & back
  frontStar.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSaveCurrent();
  });

  backStar.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSaveCurrent();
  });

  // ==========================================================================
  // LIBRARY MODAL (BROWSE / SEARCH ALL 1,000 CARDS)
  // ==========================================================================
  function openLibrary() {
    libraryLimit = 100;
    libraryModal.classList.remove('hidden');
    renderLibrary();
    setTimeout(() => librarySearchInput.focus(), 60);
  }

  function closeLibrary() {
    libraryModal.classList.add('hidden');
  }

  function getLibraryFiltered() {
    const q = stripTones(librarySearch.trim());
    return CARDS.filter((c) => {
      if (libraryTab === 'review' && !state.review.has(c.id)) return false;
      if (libraryTab === 'saved' && !state.saved.has(c.id)) return false;
      if (libraryTab === 'known' && !state.known.has(c.id)) return false;
      if (libraryTab === 'unseen' && (state.known.has(c.id) || state.review.has(c.id))) return false;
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
    const list = getLibraryFiltered();
    const visible = list.slice(0, libraryLimit);

    if (visible.length === 0) {
      libraryList.innerHTML = `<div style="padding: 40px 20px; text-align: center; color: var(--ink-muted);">No flashcards match your filter.</div>`;
    } else {
      libraryList.innerHTML = visible.map((c) => {
        const isKnown = state.known.has(c.id);
        const isReview = state.review.has(c.id);
        const isSaved = state.saved.has(c.id);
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
              <button class="lib-mini-btn ${isReview ? 'active-review' : ''}" data-lib-action="review" data-id="${c.id}" type="button" title="Toggle Review">↺</button>
              <button class="lib-mini-btn ${isKnown ? 'active-known' : ''}" data-lib-action="known" data-id="${c.id}" type="button" title="Toggle Known">✓</button>
              <button class="lib-mini-btn ${isSaved ? 'active-saved' : ''}" data-lib-action="saved" data-id="${c.id}" type="button" title="Toggle Saved">★</button>
            </div>
          </div>
        `;
      }).join('');
    }

    libraryCountLabel.textContent = `Showing ${visible.length} of ${list.length.toLocaleString()}`;
    libraryLoadMore.classList.toggle('hidden', visible.length >= list.length);
  }

  libraryList.addEventListener('click', (e) => {
    const playBtn = e.target.closest('[data-lib-speak]');
    if (playBtn) {
      speakChinese(playBtn.dataset.libSpeak, 0.95);
      return;
    }

    const actionBtn = e.target.closest('[data-lib-action]');
    if (!actionBtn) return;
    const id = Number(actionBtn.dataset.id);
    const action = actionBtn.dataset.libAction;

    if (action === 'known') {
      if (state.known.has(id)) state.known.delete(id);
      else { state.known.add(id); state.review.delete(id); }
    } else if (action === 'review') {
      if (state.review.has(id)) state.review.delete(id);
      else { state.review.add(id); state.known.delete(id); }
    } else if (action === 'saved') {
      if (state.saved.has(id)) state.saved.delete(id);
      else state.saved.add(id);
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
  // Hub filter chips
  hubFilterChips.addEventListener('click', (e) => {
    const chip = e.target.closest('.filter-chip');
    if (!chip) return;
    state.filter = chip.dataset.filter;
    syncHubControls();
    updateAllCounts();
  });

  hubTopicChips.addEventListener('click', (e) => {
    const chip = e.target.closest('.topic-chip');
    if (!chip) return;
    state.topic = chip.dataset.topic;
    updateAllCounts();
  });

  $('start-zh-en').addEventListener('click', () => startSession('zh-en'));
  $('start-en-zh').addEventListener('click', () => startSession('en-zh'));

  // Study header controls
  $('back-hub-btn').addEventListener('click', showHub);

  toggleZhEn.addEventListener('click', () => {
    if (state.mode === 'zh-en') return;
    state.mode = 'zh-en';
    toggleZhEn.classList.add('active');
    toggleEnZh.classList.remove('active');
    renderCurrentCard();
    showToast('Switched to Chinese → English');
  });

  toggleEnZh.addEventListener('click', () => {
    if (state.mode === 'en-zh') return;
    state.mode = 'en-zh';
    toggleEnZh.classList.add('active');
    toggleZhEn.classList.remove('active');
    renderCurrentCard();
    showToast('Switched to English → Chinese');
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

  $('empty-home-btn').addEventListener('click', showHub);

  // Library modal events
  $('hub-browse-btn').addEventListener('click', openLibrary);
  $('study-browse-btn').addEventListener('click', openLibrary);
  $('close-library-btn').addEventListener('click', closeLibrary);
  $('library-backdrop').addEventListener('click', closeLibrary);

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
    if (!confirm(`Reset all Known, Review, and Saved progress across all ${CARDS.length.toLocaleString()} cards?`)) return;
    state.known.clear();
    state.review.clear();
    state.saved.clear();
    saveState();
    updateAllCounts();
    renderLibrary();
    if (studyView.classList.contains('active')) {
      buildAndShuffleDeck();
    }
    showToast('All progress reset');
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
      if (currentIndex < deck.length) speakChinese(deck[currentIndex].zh, 0.95);
    } else if (e.key === 's' || e.key === 'S') {
      e.preventDefault();
      toggleSaveCurrent();
    } else if (e.key === 'z' || e.key === 'Z' || e.key === 'Backspace') {
      e.preventDefault();
      undoLastSwipe();
    }
  });

  // ==========================================================================
  // INITIALIZE
  // ==========================================================================
  loadState();
  populateTopics();
  syncHubControls();
  updateAllCounts();
})();
