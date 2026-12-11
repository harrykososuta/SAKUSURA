// 編集画面のスライド上添削（位置指定ピンコメント＋手書き赤ペン）機能。
// データは lectures/<slug>/reviews.json に分離保存し、共有ZIPで往復できる。
// 再生画面・動画・PDFには一切表示されない。
import {
  REVIEW_PEN_COLORS,
  REVIEW_PEN_WIDTHS,
  STAGE_WIDTH,
  STAGE_HEIGHT,
  emptyReviews,
  createReviewId,
  reviewStrokePath,
  reviewSummary,
  slideReviewSummary,
} from './reviews.js';
import { setupShare, openShareExport } from './share-ui.js';

const AUTHOR_STORAGE_KEY = 'sakusura.reviewAuthor';
const SVG_NS = 'http://www.w3.org/2000/svg';

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const round1 = n => Math.round(n * 10) / 10;

function formatDate(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch { return ''; }
}

export function initEditorReviews({ current, navigateToSlide, openDetailsPanel, saveLectureIfDirty, showStatus, showError, decorateAfterList }) {
  const $ = id => document.getElementById(id);

  // 共有ZIP書き出しダイアログ（編集画面は書き出し専用。ドロップ取り込みは無効にする）
  setupShare({
    allowDrop: false,
    status: (text, isError) => { if (isError) showError(text); else showStatus(text); },
    showError: text => showError(text),
    refresh: () => void load(current().name),
  });

  let loadedName = '';
  let reviews = emptyReviews();
  let revision = 'empty';
  let shareInfo = null;
  let active = false;          // 添削モード ON/OFF
  let visible = true;          // 添削オーバーレイ表示 ON/OFF
  let tool = 'pin';            // 'pin' | 'pen' | 'eraser'
  let penColor = REVIEW_PEN_COLORS[0].value;
  let penWidth = REVIEW_PEN_WIDTHS[1].value;
  let rightTab = 'edit';       // 'edit' | 'reviews'
  let scope = 'slide';         // 'slide' | 'all'
  let showResolved = true;
  let activePinId = null;      // 吹き出しを開いている既存ピンID
  let draftPin = null;         // 新規ピン作成中 { slideId, x, y }
  let drawing = null;          // 描画中ストローク
  let draggingPin = null;      // ドラッグ中の既存ピン
  let erasing = false;
  let savingPromise = Promise.resolve();
  let pendingSave = false;
  let loadSeq = 0;

  const authorInput = $('review-author');
  const readStoredAuthor = () => {
    try { return localStorage.getItem(AUTHOR_STORAGE_KEY) ?? ''; } catch { return ''; }
  };
  const rememberAuthor = value => {
    try { if (value) localStorage.setItem(AUTHOR_STORAGE_KEY, value); } catch { /* 無視 */ }
  };
  const currentAuthor = () => (authorInput?.value.trim() || readStoredAuthor() || '添削者').slice(0, 60);

  if (authorInput) {
    authorInput.value = readStoredAuthor();
    authorInput.addEventListener('input', () => rememberAuthor(authorInput.value.trim()));
  }

  function setSaveStatus(text = '') {
    const el = $('review-save-status');
    if (el) el.textContent = text;
  }

  function currentSlideId() {
    const state = current();
    return state.lecture?.slides?.[state.index]?.id ?? null;
  }

  function slideIndexById(slideId) {
    const slides = current().lecture?.slides ?? [];
    return slides.findIndex(s => s.id === slideId);
  }

  function stageCoords(event) {
    const stageEl = $('stage');
    const rect = stageEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: 0, y: 0 };
    return {
      x: round1(clamp((event.clientX - rect.left) / rect.width * STAGE_WIDTH, 0, STAGE_WIDTH)),
      y: round1(clamp((event.clientY - rect.top) / rect.height * STAGE_HEIGHT, 0, STAGE_HEIGHT)),
    };
  }

  function persist() {
    const targetName = loadedName;
    if (!targetName) return Promise.resolve();
    pendingSave = true;
    setSaveStatus('添削を保存中…');
    const snapshot = structuredClone(reviews);
    savingPromise = savingPromise.catch(() => {}).then(async () => {
      if (targetName !== loadedName) return;
      try {
        const response = await fetch(`/api/lecture/reviews?name=${encodeURIComponent(targetName)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'X-Studio-Editor': '1' },
          body: JSON.stringify({ reviews: snapshot, revision }),
        });
        const data = await response.json();
        if (targetName !== loadedName) return;
        if (!response.ok) throw new Error(data.error || '添削を保存できませんでした。');
        revision = data.revision;
        pendingSave = false;
        setSaveStatus('添削を保存済み');
      } catch (error) {
        pendingSave = false;
        setSaveStatus('保存エラー');
        showError(error.message);
      }
    });
    return savingPromise;
  }

  function setRightTab(next) {
    rightTab = next;
    $('tab-edit')?.setAttribute('aria-selected', String(next === 'edit'));
    $('tab-reviews')?.setAttribute('aria-selected', String(next === 'reviews'));
    $('properties-panel').hidden = next !== 'edit';
    $('reviews-panel').hidden = next !== 'reviews';
    if ($('element-actions')) {
      if (next === 'reviews') $('element-actions').style.visibility = 'hidden';
      else $('element-actions').style.visibility = '';
    }
    if (next === 'reviews') {
      openDetailsPanel();
      renderPanel();
    }
  }

  function setActive(next, { openTab = true } = {}) {
    active = Boolean(next);
    if (active) {
      visible = true;
      if (openTab) setRightTab('reviews');
    } else {
      draftPin = null;
      drawing = null;
      erasing = false;
    }
    document.body.classList.toggle('is-review-mode', active);
    document.body.dataset.reviewTool = tool;
    $('review-toggle')?.setAttribute('aria-pressed', String(active));
    $('review-visibility')?.setAttribute('aria-pressed', String(visible));
    $('review-bar').hidden = !active;
    renderAll();
  }

  function setTool(next) {
    tool = next;
    document.body.dataset.reviewTool = tool;
    for (const btn of document.querySelectorAll('[data-review-tool]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.reviewTool === tool));
    }
    $('review-pen-options').hidden = tool !== 'pen';
    if (tool !== 'pin') draftPin = null;
    renderOverlay();
  }

  function updateShareBanner() {
    const banner = $('share-banner');
    if (!banner) return;
    if (!shareInfo?.importedAt) {
      banner.hidden = true;
      return;
    }
    const sum = reviewSummary(reviews);
    const reviewNote = sum.hasAny
      ? `現在、未解決コメント ${sum.openPins}件・赤ペン ${sum.strokes}本があります。`
      : 'スライド上の「添削」からピンコメントや赤ペンを入れて、共有ZIPで相手に返せます。';
    $('share-banner-text').textContent = `送り主：${shareInfo.author || '不明'}（v${shareInfo.revision}） — ${reviewNote}`;
    banner.hidden = false;
  }

  function updateBadges() {
    const sum = reviewSummary(reviews);
    const totalCount = sum.openPins + sum.strokes;
    for (const id of ['review-toggle-badge', 'tab-reviews-badge']) {
      const el = $(id);
      if (!el) continue;
      el.hidden = totalCount === 0;
      el.textContent = String(totalCount);
    }
    const slideId = currentSlideId();
    const slideStrokes = reviews.strokes.filter(s => s.slideId === slideId);
    const hasStrokes = slideStrokes.length > 0;
    for (const id of ['review-stroke-undo', 'review-stroke-clear', 'panel-stroke-undo', 'panel-stroke-clear']) {
      const btn = $(id);
      if (btn) btn.disabled = !hasStrokes;
    }
    const countLabel = $('panel-stroke-count');
    if (countLabel) countLabel.textContent = `このスライドの赤ペン：${slideStrokes.length}本`;
    updateShareBanner();
    decorateSlideList();
  }

  function pinNumberMap() {
    // スライドごとに 1, 2, 3... の通し番号を振る
    const map = new Map();
    const counters = new Map();
    for (const pin of reviews.pins) {
      const n = (counters.get(pin.slideId) ?? 0) + 1;
      counters.set(pin.slideId, n);
      map.set(pin.id, n);
    }
    return map;
  }

  function renderStrokes() {
    const svg = $('review-strokes');
    if (!svg) return;
    svg.replaceChildren();
    const slideId = currentSlideId();
    if (!slideId) return;
    for (const stroke of reviews.strokes) {
      if (stroke.slideId !== slideId) continue;
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', reviewStrokePath(stroke.points));
      path.setAttribute('stroke', stroke.color);
      path.setAttribute('stroke-width', String(stroke.width));
      path.dataset.strokeId = stroke.id;
      svg.append(path);
    }
  }

  function positionPopover(x, y) {
    const pop = $('review-popover');
    const shell = $('stage-shell');
    if (!pop || !shell) return;
    const rect = shell.getBoundingClientRect();
    const px = (x / STAGE_WIDTH) * rect.width;
    const py = (y / STAGE_HEIGHT) * rect.height;
    const popW = pop.offsetWidth || 310;
    const popH = pop.offsetHeight || 220;
    const left = px + 24 + popW <= rect.width - 8 ? px + 20 : Math.max(8, px - popW - 20);
    const top = clamp(py - 28, 8, Math.max(8, rect.height - popH - 8));
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  function closePopover() {
    activePinId = null;
    draftPin = null;
    const pop = $('review-popover');
    if (pop) { pop.hidden = true; pop.replaceChildren(); }
    renderPins();
    renderPanel();
  }

  function renderPopover() {
    const pop = $('review-popover');
    if (!pop) return;
    const slideId = currentSlideId();
    if (!visible || !slideId) { pop.hidden = true; return; }

    if (draftPin && draftPin.slideId === slideId) {
      pop.replaceChildren();
      const head = document.createElement('div'); head.className = 'review-pop-head';
      const title = document.createElement('strong'); title.textContent = '新しい添削コメント';
      const closeBtn = document.createElement('button'); closeBtn.type = 'button'; closeBtn.className = 'review-pop-close'; closeBtn.textContent = '×'; closeBtn.setAttribute('aria-label', '閉じる');
      closeBtn.addEventListener('click', closePopover);
      head.append(title, closeBtn);

      const form = document.createElement('form'); form.className = 'review-pop-form';
      const textarea = document.createElement('textarea');
      textarea.placeholder = '修正の提案や確認事項を入力…（Ctrl+Enter で追加）';
      textarea.maxLength = 2000;
      textarea.required = true;
      const actions = document.createElement('div'); actions.className = 'review-pop-actions';
      const right = document.createElement('div'); right.className = 'review-pop-actions-right';
      const cancelBtn = document.createElement('button'); cancelBtn.type = 'button'; cancelBtn.textContent = 'キャンセル';
      cancelBtn.addEventListener('click', closePopover);
      const submitBtn = document.createElement('button'); submitBtn.type = 'submit'; submitBtn.className = 'is-primary'; submitBtn.textContent = 'コメントを追加';
      right.append(cancelBtn, submitBtn);
      actions.append(right);
      form.append(textarea, actions);

      const submitDraft = () => {
        const text = textarea.value.trim();
        if (!text) { textarea.focus(); return; }
        const pin = {
          id: createReviewId('pin'),
          slideId: draftPin.slideId,
          x: draftPin.x,
          y: draftPin.y,
          author: currentAuthor(),
          text,
          createdAt: new Date().toISOString(),
          resolved: false,
          resolvedAt: null,
          resolvedBy: null,
          replies: [],
        };
        reviews.pins.push(pin);
        draftPin = null;
        activePinId = pin.id;
        renderAll();
        void persist();
      };
      form.addEventListener('submit', event => { event.preventDefault(); submitDraft(); });
      textarea.addEventListener('keydown', event => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) { event.preventDefault(); submitDraft(); }
        else if (event.key === 'Escape') { event.preventDefault(); closePopover(); }
      });

      pop.append(head, form);
      pop.hidden = false;
      positionPopover(draftPin.x, draftPin.y);
      textarea.focus();
      return;
    }

    const pin = reviews.pins.find(p => p.id === activePinId && p.slideId === slideId);
    if (!pin) { pop.hidden = true; pop.replaceChildren(); return; }

    const num = pinNumberMap().get(pin.id) ?? 1;
    pop.replaceChildren();
    const head = document.createElement('div'); head.className = 'review-pop-head';
    const title = document.createElement('strong');
    const pill = document.createElement('span'); pill.className = 'review-card-pill'; pill.textContent = String(num);
    if (pin.resolved) pill.style.background = '#16a34a';
    title.append(pill, document.createTextNode(pin.resolved ? '解決済みの添削' : '添削コメント'));
    const closeBtn = document.createElement('button'); closeBtn.type = 'button'; closeBtn.className = 'review-pop-close'; closeBtn.textContent = '×'; closeBtn.setAttribute('aria-label', '閉じる');
    closeBtn.addEventListener('click', closePopover);
    head.append(title, closeBtn);

    const meta = document.createElement('div'); meta.className = 'review-pop-meta';
    meta.textContent = `${pin.author || '添削者'} · ${formatDate(pin.createdAt)}`;

    const body = document.createElement('div'); body.className = 'review-pop-body';
    body.textContent = pin.text;

    pop.append(head, meta, body);

    if (pin.replies?.length) {
      const list = document.createElement('div'); list.className = 'review-pop-replies';
      for (const reply of pin.replies) {
        const item = document.createElement('div'); item.className = 'review-reply-item';
        const rMeta = document.createElement('div'); rMeta.className = 'review-reply-meta';
        rMeta.textContent = `${reply.author || '添削者'} · ${formatDate(reply.createdAt)}`;
        const rText = document.createElement('div'); rText.className = 'review-reply-text';
        rText.textContent = reply.text;
        item.append(rMeta, rText);
        list.append(item);
      }
      pop.append(list);
    }

    const form = document.createElement('form'); form.className = 'review-pop-form';
    const replyInput = document.createElement('textarea');
    replyInput.placeholder = '返信を入力…（Ctrl+Enter で送信）';
    replyInput.maxLength = 2000;
    replyInput.rows = 2;
    const actions = document.createElement('div'); actions.className = 'review-pop-actions';
    const resolveBtn = document.createElement('button');
    resolveBtn.type = 'button';
    resolveBtn.className = 'is-resolve';
    resolveBtn.textContent = pin.resolved ? '未解決に戻す' : '解決済みにする';
    resolveBtn.addEventListener('click', () => {
      pin.resolved = !pin.resolved;
      pin.resolvedAt = pin.resolved ? new Date().toISOString() : null;
      pin.resolvedBy = pin.resolved ? currentAuthor() : null;
      renderAll();
      void persist();
    });
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'is-danger';
    delBtn.textContent = '削除';
    delBtn.addEventListener('click', () => {
      reviews.pins = reviews.pins.filter(p => p.id !== pin.id);
      activePinId = null;
      renderAll();
      void persist();
    });
    const right = document.createElement('div'); right.className = 'review-pop-actions-right';
    const replyBtn = document.createElement('button'); replyBtn.type = 'submit'; replyBtn.className = 'is-primary'; replyBtn.textContent = '返信';
    right.append(replyBtn);
    actions.append(resolveBtn, delBtn, right);
    form.append(replyInput, actions);

    const submitReply = () => {
      const text = replyInput.value.trim();
      if (!text) { replyInput.focus(); return; }
      pin.replies ??= [];
      pin.replies.push({ id: createReviewId('rep'), author: currentAuthor(), text, createdAt: new Date().toISOString() });
      renderAll();
      void persist();
    };
    form.addEventListener('submit', event => { event.preventDefault(); submitReply(); });
    replyInput.addEventListener('keydown', event => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) { event.preventDefault(); submitReply(); }
      else if (event.key === 'Escape') { event.preventDefault(); closePopover(); }
    });

    pop.append(form);
    pop.hidden = false;
    positionPopover(pin.x, pin.y);
  }

  function renderPins() {
    const container = $('review-pins');
    if (!container) return;
    container.replaceChildren();
    const slideId = currentSlideId();
    if (!slideId) return;
    const nums = pinNumberMap();
    for (const pin of reviews.pins) {
      if (pin.slideId !== slideId) continue;
      if (!showResolved && pin.resolved && pin.id !== activePinId) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'review-pin';
      if (pin.resolved) btn.classList.add('is-resolved');
      if (pin.id === activePinId) btn.classList.add('is-active');
      btn.style.left = `${(pin.x / STAGE_WIDTH) * 100}%`;
      btn.style.top = `${(pin.y / STAGE_HEIGHT) * 100}%`;
      btn.textContent = String(nums.get(pin.id) ?? '');
      btn.dataset.pinId = pin.id;
      btn.title = `${pin.author || '添削者'}: ${pin.text.slice(0, 60)}`;
      btn.setAttribute('aria-label', `添削ピン ${nums.get(pin.id)} ${pin.resolved ? '解決済み' : '未解決'}`);
      btn.addEventListener('pointerdown', event => {
        event.stopPropagation();
        if (event.button !== 0) return;
        if (!active || tool !== 'pin') return;
        draggingPin = { pin, startX: event.clientX, startY: event.clientY, moved: false, pointerId: event.pointerId };
        btn.setPointerCapture(event.pointerId);
      });
      btn.addEventListener('pointermove', event => {
        if (!draggingPin || draggingPin.pin.id !== pin.id || draggingPin.pointerId !== event.pointerId) return;
        if (!draggingPin.moved && Math.hypot(event.clientX - draggingPin.startX, event.clientY - draggingPin.startY) < 4) return;
        draggingPin.moved = true;
        const pt = stageCoords(event);
        pin.x = pt.x;
        pin.y = pt.y;
        btn.style.left = `${(pin.x / STAGE_WIDTH) * 100}%`;
        btn.style.top = `${(pin.y / STAGE_HEIGHT) * 100}%`;
        if (activePinId === pin.id) positionPopover(pin.x, pin.y);
      });
      btn.addEventListener('pointerup', event => {
        if (!draggingPin || draggingPin.pin.id !== pin.id) return;
        const moved = draggingPin.moved;
        if (btn.hasPointerCapture(event.pointerId)) btn.releasePointerCapture(event.pointerId);
        draggingPin = null;
        if (moved) void persist();
      });
      btn.addEventListener('click', event => {
        event.stopPropagation();
        if (draggingPin?.moved) return;
        draftPin = null;
        activePinId = activePinId === pin.id ? null : pin.id;
        renderPins();
        renderPopover();
        renderPanel();
      });
      container.append(btn);
    }

    if (draftPin && draftPin.slideId === slideId) {
      const marker = document.createElement('button');
      marker.type = 'button';
      marker.className = 'review-pin is-draft';
      marker.style.left = `${(draftPin.x / STAGE_WIDTH) * 100}%`;
      marker.style.top = `${(draftPin.y / STAGE_HEIGHT) * 100}%`;
      marker.textContent = '+';
      marker.setAttribute('aria-label', '新規コメントの位置');
      container.append(marker);
    }
  }

  function renderOverlay() {
    const overlay = $('review-overlay');
    if (!overlay) return;
    overlay.hidden = !visible && !active;
    if (overlay.hidden) return;
    renderStrokes();
    renderPins();
    renderPopover();
  }

  function renderPanel() {
    const list = $('reviews-list');
    if (!list) return;
    list.replaceChildren();
    const slideId = currentSlideId();
    const nums = pinNumberMap();
    const items = reviews.pins.filter(pin => {
      if (scope === 'slide' && pin.slideId !== slideId) return false;
      if (!showResolved && pin.resolved) return false;
      return true;
    });
    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'reviews-empty';
      empty.textContent = scope === 'slide'
        ? 'このスライドには添削コメントがありません。\n上の「添削」を押してスライド上をクリックするとピンを置けます。'
        : '添削コメントはまだありません。\n上の「添削」からピンや赤ペンで書き込めます。';
      list.append(empty);
      return;
    }
    for (const pin of items) {
      const card = document.createElement('article');
      card.className = 'review-card';
      if (pin.resolved) card.classList.add('is-resolved');
      if (pin.id === activePinId) card.classList.add('is-active');
      const idx = slideIndexById(pin.slideId);
      const pageLabel = idx >= 0 ? `P.${String(idx + 1).padStart(2, '0')}` : pin.slideId;
      const head = document.createElement('div'); head.className = 'review-card-head';
      const numWrap = document.createElement('span'); numWrap.className = 'review-card-num';
      const pill = document.createElement('span'); pill.className = 'review-card-pill'; pill.textContent = String(nums.get(pin.id) ?? 1);
      numWrap.append(pill, document.createTextNode(scope === 'all' ? `${pageLabel} · ${pin.author || '添削者'}` : (pin.author || '添削者')));
      const status = document.createElement('span'); status.className = 'review-card-status';
      status.textContent = pin.resolved ? '解決済み' : '未解決';
      head.append(numWrap, status);

      const text = document.createElement('div'); text.className = 'review-card-text';
      text.textContent = pin.text;

      const meta = document.createElement('div'); meta.className = 'review-card-meta';
      meta.append(
        Object.assign(document.createElement('span'), { textContent: formatDate(pin.createdAt) }),
        Object.assign(document.createElement('span'), { textContent: pin.replies?.length ? `返信 ${pin.replies.length}件` : '' }),
      );
      card.append(head, text, meta);
      card.addEventListener('click', () => {
        visible = true;
        $('review-visibility')?.setAttribute('aria-pressed', 'true');
        draftPin = null;
        activePinId = pin.id;
        if (pin.slideId !== currentSlideId() && idx >= 0) {
          navigateToSlide(idx);
        }
        renderAll();
      });
      list.append(card);
    }
  }

  function decorateSlideList() {
    const deck = current().lecture;
    if (!deck) return;
    const buttons = $('slide-list')?.querySelectorAll('.slide-item') ?? [];
    for (const button of buttons) {
      const i = Number(button.dataset.index);
      const s = deck.slides[i];
      if (!s) continue;
      const footer = button.querySelector('.slide-item-footer');
      if (!footer) continue;
      footer.querySelector('.slide-review-badge')?.remove();
      const sum = slideReviewSummary(reviews, s.id);
      if (!sum.totalPins && !sum.strokes) continue;
      const badge = document.createElement('span');
      badge.className = 'slide-review-badge';
      if (sum.openPins === 0 && sum.strokes === 0) badge.classList.add('is-all-resolved');
      const parts = [];
      if (sum.openPins) parts.push(`添削${sum.openPins}`);
      else if (sum.resolvedPins) parts.push(`済${sum.resolvedPins}`);
      if (sum.strokes) parts.push(`ペン${sum.strokes}`);
      badge.textContent = parts.join('·');
      footer.append(badge);
    }
    decorateAfterList?.();
  }

  function renderAll() {
    updateBadges();
    renderOverlay();
    if (rightTab === 'reviews') renderPanel();
  }

  function undoStroke() {
    const slideId = currentSlideId();
    if (!slideId) return;
    for (let i = reviews.strokes.length - 1; i >= 0; i--) {
      if (reviews.strokes[i].slideId === slideId) {
        reviews.strokes.splice(i, 1);
        renderAll();
        void persist();
        return;
      }
    }
  }

  function clearSlideStrokes() {
    const slideId = currentSlideId();
    if (!slideId) return;
    const before = reviews.strokes.length;
    reviews.strokes = reviews.strokes.filter(s => s.slideId !== slideId);
    if (reviews.strokes.length !== before) {
      renderAll();
      void persist();
    }
  }

  function eraseStrokeById(strokeId) {
    if (!strokeId) return;
    const before = reviews.strokes.length;
    reviews.strokes = reviews.strokes.filter(s => s.id !== strokeId);
    if (reviews.strokes.length !== before) {
      renderAll();
      void persist();
    }
  }

  async function triggerShareExport() {
    const state = current();
    if (!state.lecture || !state.name) return;
    if (pendingSave) await savingPromise;
    if (state.dirty) {
      const ok = await saveLectureIfDirty();
      if (!ok) return;
    }
    await openShareExport({
      kind: 'lecture',
      name: state.name,
      title: state.lecture.title,
      share: shareInfo,
    });
  }

  // オーバーレイのポインターイベント（添削モード時）
  const overlay = $('review-overlay');
  overlay?.addEventListener('pointerdown', event => {
    if (!active || event.button !== 0) return;
    if (event.target.closest('#review-popover') || event.target.closest('.review-pin')) return;
    const slideId = currentSlideId();
    if (!slideId) return;
    event.preventDefault();
    event.stopPropagation();

    if (tool === 'pin') {
      const pt = stageCoords(event);
      activePinId = null;
      draftPin = { slideId, x: pt.x, y: pt.y };
      renderPins();
      renderPopover();
      return;
    }

    if (tool === 'pen') {
      const pt = stageCoords(event);
      const stroke = {
        id: createReviewId('str'),
        slideId,
        author: currentAuthor(),
        color: penColor,
        width: penWidth,
        points: [[pt.x, pt.y]],
        createdAt: new Date().toISOString(),
      };
      reviews.strokes.push(stroke);
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', reviewStrokePath(stroke.points));
      path.setAttribute('stroke', stroke.color);
      path.setAttribute('stroke-width', String(stroke.width));
      path.dataset.strokeId = stroke.id;
      $('review-strokes').append(path);
      drawing = { stroke, path, pointerId: event.pointerId };
      overlay.setPointerCapture(event.pointerId);
      return;
    }

    if (tool === 'eraser') {
      erasing = true;
      const hit = event.target.closest('path[data-stroke-id]');
      if (hit) eraseStrokeById(hit.dataset.strokeId);
    }
  });

  overlay?.addEventListener('pointermove', event => {
    if (drawing && drawing.pointerId === event.pointerId) {
      const events = event.getCoalescedEvents?.() ?? [event];
      for (const item of events) {
        const pt = stageCoords(item);
        const last = drawing.stroke.points.at(-1);
        if (!last || Math.hypot(pt.x - last[0], pt.y - last[1]) >= 2.5) {
          if (drawing.stroke.points.length < 2000) drawing.stroke.points.push([pt.x, pt.y]);
        }
      }
      drawing.path.setAttribute('d', reviewStrokePath(drawing.stroke.points));
      return;
    }
    if (erasing && tool === 'eraser') {
      const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest?.('path[data-stroke-id]');
      if (hit) eraseStrokeById(hit.dataset.strokeId);
    }
  });

  const finishDraw = event => {
    if (drawing && (!event || drawing.pointerId === event.pointerId)) {
      if (event && overlay.hasPointerCapture(event.pointerId)) overlay.releasePointerCapture(event.pointerId);
      drawing = null;
      renderAll();
      void persist();
    }
    erasing = false;
  };
  overlay?.addEventListener('pointerup', finishDraw);
  overlay?.addEventListener('pointercancel', finishDraw);

  // ツールバー・ボタン類の配線
  $('review-toggle')?.addEventListener('click', () => setActive(!active));
  $('review-exit')?.addEventListener('click', () => setActive(false));
  $('review-visibility')?.addEventListener('click', () => {
    visible = !visible;
    if (!visible && active) setActive(false);
    $('review-visibility').setAttribute('aria-pressed', String(visible));
    renderOverlay();
  });
  for (const btn of document.querySelectorAll('[data-review-tool]')) {
    btn.addEventListener('click', () => setTool(btn.dataset.reviewTool));
  }

  // ペンの色・太さボタンを生成
  const colorWrap = $('review-pen-colors');
  if (colorWrap) {
    for (const item of REVIEW_PEN_COLORS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'review-color-dot';
      btn.style.background = item.value;
      btn.title = item.label;
      btn.setAttribute('aria-label', `ペンの色：${item.label}`);
      btn.setAttribute('aria-pressed', String(item.value === penColor));
      btn.addEventListener('click', () => {
        penColor = item.value;
        for (const other of colorWrap.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === btn));
      });
      colorWrap.append(btn);
    }
  }
  const widthWrap = $('review-pen-widths');
  if (widthWrap) {
    for (const item of REVIEW_PEN_WIDTHS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'review-width-btn';
      btn.textContent = item.label;
      btn.title = `太さ：${item.label}`;
      btn.setAttribute('aria-pressed', String(item.value === penWidth));
      btn.addEventListener('click', () => {
        penWidth = item.value;
        for (const other of widthWrap.querySelectorAll('button')) other.setAttribute('aria-pressed', String(other === btn));
      });
      widthWrap.append(btn);
    }
  }

  $('review-stroke-undo')?.addEventListener('click', undoStroke);
  $('review-stroke-clear')?.addEventListener('click', clearSlideStrokes);
  $('panel-stroke-undo')?.addEventListener('click', undoStroke);
  $('panel-stroke-clear')?.addEventListener('click', clearSlideStrokes);

  $('tab-edit')?.addEventListener('click', () => setRightTab('edit'));
  $('tab-reviews')?.addEventListener('click', () => setRightTab('reviews'));
  $('reviews-scope-slide')?.addEventListener('click', () => {
    scope = 'slide';
    $('reviews-scope-slide').setAttribute('aria-pressed', 'true');
    $('reviews-scope-all').setAttribute('aria-pressed', 'false');
    renderPanel();
  });
  $('reviews-scope-all')?.addEventListener('click', () => {
    scope = 'all';
    $('reviews-scope-slide').setAttribute('aria-pressed', 'false');
    $('reviews-scope-all').setAttribute('aria-pressed', 'true');
    renderPanel();
  });
  $('reviews-show-resolved')?.addEventListener('change', event => {
    showResolved = event.target.checked;
    renderAll();
  });

  for (const id of ['editor-share-export', 'panel-share-export', 'share-banner-export']) {
    $(id)?.addEventListener('click', () => void triggerShareExport());
  }
  $('share-banner-review')?.addEventListener('click', () => setActive(true));

  // Esc キーで吹き出しを閉じる／添削モードを抜ける
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (document.querySelector('dialog[open]')) return;
    if (draftPin || activePinId) {
      event.preventDefault();
      closePopover();
    } else if (active && !event.target.matches('input,textarea,select')) {
      event.preventDefault();
      setActive(false);
    }
  });

  async function load(lectureName) {
    const seq = ++loadSeq;
    loadedName = lectureName || '';
    activePinId = null;
    draftPin = null;
    drawing = null;
    reviews = emptyReviews();
    revision = 'empty';
    shareInfo = null;
    setSaveStatus('');
    if (!loadedName) { renderAll(); return; }
    try {
      const response = await fetch(`/api/lecture/reviews?name=${encodeURIComponent(loadedName)}`, { cache: 'no-store' });
      if (!response.ok) return;
      const data = await response.json();
      if (seq !== loadSeq || loadedName !== lectureName) return;
      reviews = data.reviews ?? emptyReviews();
      revision = data.revision ?? 'empty';
      shareInfo = data.share ?? null;
      if (authorInput && !authorInput.value.trim() && data.defaultAuthor) {
        authorInput.value = data.defaultAuthor;
      }
      renderAll();
    } catch { /* 添削が読めなくても本体編集は止めない */ }
  }

  return {
    load,
    onSlideChange() {
      activePinId = null;
      draftPin = null;
      renderAll();
    },
    onResize() {
      if (draftPin) positionPopover(draftPin.x, draftPin.y);
      else if (activePinId) {
        const pin = reviews.pins.find(p => p.id === activePinId);
        if (pin) positionPopover(pin.x, pin.y);
      }
    },
    decorateSlideList,
    isActive: () => active,
    setActive,
    setTool,
    get state() { return { reviews, revision, active, visible, tool, shareInfo }; },
  };
}
