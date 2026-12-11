import { plainText } from './core.js';

const $ = id => document.getElementById(id);

export function initFinishCheck({ current, save, saveError, navigate }) {
  const dialog = $('finish-check-dialog'), status = $('finish-check-status');
  const results = $('finish-check-results'), run = $('finish-check-run');
  const silent = $('finish-check-silent');
  const radios = dialog.querySelectorAll('input[type="radio"]');
  const trail = $('finish-check-trail'), trailText = $('finish-check-trail-text');
  const trailNext = $('finish-check-trail-next');
  let lectureName, result, running = false, failure = '';
  // 指摘から該当箇所へ移動したあと、結果へ戻る・次の指摘へ進むための状態（開いた指摘には確認済みの印を付ける）。
  let opened = null, visited = new Set();
  const ordered = report => [...report.issues].sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'));
  const pageOf = (state, issue) => state.lecture?.slides.findIndex(slide => slide.id === issue.slideId) ?? -1;

  function hideTrail() { opened = null; trail.hidden = true; }
  // 左のスライド一覧に、ページごとの指摘の数を出す。押すとそのページの最初の指摘を開く。
  function decorateSlideList() {
    const state = current();
    for (const old of document.querySelectorAll('#slide-list .slide-check-badge')) old.remove();
    if (!result || !state.lecture || state.name !== result.name) return;
    const issues = ordered(result);
    for (const button of document.querySelectorAll('#slide-list .slide-item')) {
      const page = state.lecture.slides[Number(button.dataset.index)];
      const footer = button.querySelector('.slide-item-footer');
      if (!page || !footer) continue;
      const mine = issues.map((issue, at) => ({ issue, at })).filter(({ issue }) => issue.slideId === page.id);
      if (!mine.length) continue;
      const errors = mine.filter(({ issue }) => issue.severity === 'error').length;
      const badge = document.createElement('span');
      badge.className = 'slide-check-badge';
      badge.dataset.tone = errors ? 'error' : 'warning';
      if (mine.every(({ at }) => visited.has(at))) badge.dataset.visited = 'true';
      badge.textContent = errors ? `要修正${errors}` : `要確認${mine.length}`;
      badge.title = `仕上げチェックの指摘 ${mine.length}件（押すと最初の指摘を開きます）`;
      badge.addEventListener('click', event => { event.stopPropagation(); openIssue(mine[0].at); });
      footer.append(badge);
    }
  }
  function paintTrail() {
    const state = current();
    if (!opened || opened.report !== result || state.name !== result.name) { trail.hidden = true; return; }
    const issues = ordered(result);
    const issue = issues[opened.at];
    const rest = issues.slice(opened.at + 1).some(next => pageOf(state, next) >= 0);
    trail.hidden = false;
    trail.dataset.tone = issue.severity;
    trailText.textContent = `${opened.at + 1}/${issues.length}　${issue.message}`;
    trailNext.disabled = !rest || state.busy;
  }
  // 指摘 at 番目の箇所を開く。要素まで特定できれば選択状態にする。
  function openIssue(at) {
    const live = current();
    if (live.busy || !result || live.name !== result.name) return false;
    const issue = ordered(result)[at];
    const next = issue ? pageOf(live, issue) : -1;
    if (next < 0) return false;
    if (dialog.open) dialog.close();
    navigate(next, issue.elementKey);
    opened = { report: result, at };
    visited.add(at);
    paintTrail();
    decorateSlideList();
    return true;
  }

  function paint() {
    if (!dialog.open) return;
    const state = current();
    const report = result?.name === state.name && result.silent === silent.checked ? result : null;
    const stale = report && (report.revision !== state.revision || state.dirty);
    run.disabled = running || state.busy;
    for (const radio of radios) radio.disabled = running;
    run.textContent = running ? 'チェック中…' : state.dirty ? '保存してチェック' : report ? '再チェック' : 'チェックを実行';
    status.dataset.tone = failure ? 'error' : '';
    results.replaceChildren();
    if (running || failure || !report) {
      status.textContent = running ? '全ページの表示・画像・タイミングを確認しています…' : failure || 'はみ出し・重なり、画像、表示タイミング、総尺を確認します。';
      return;
    }
    const errors = report.issues.filter(issue => issue.severity === 'error').length;
    const warnings = report.issues.length - errors;
    const message = errors || warnings ? `要修正 ${errors}件　要確認 ${warnings}件` : '指摘はありません';
    status.textContent = `${stale ? '前回の結果です。変更後は再チェックしてください。\n' : ''}${message}　表示 ${report.checkedPages}/${report.pages}枚　総尺 ${report.duration}秒 / 目標 ${report.targetSeconds}秒`;
    for (const [at, issue] of ordered(report).entries()) {
      const row = document.createElement('li');
      const index = state.lecture.slides.findIndex(slide => slide.id === issue.slideId);
      const page = state.lecture.slides[index];
      const item = document.createElement(page ? 'button' : 'div');
      const level = document.createElement('span');
      const heading = document.createElement('strong');
      const message = document.createElement('span');
      item.className = 'finish-check-item';
      level.className = 'finish-check-level';
      level.dataset.tone = issue.severity;
      level.textContent = issue.severity === 'error' ? '要修正' : '要確認';
      heading.textContent = page ? `${index + 1}ページ　${plainText(page.title)}` : issue.slideId ? '前回のチェック対象ページ' : '講義全体';
      message.className = 'finish-check-message';
      message.textContent = issue.message;
      item.append(level, heading, message);
      item.dataset.at = at;
      if (report === result && visited.has(at)) {
        const done = document.createElement('span');
        done.className = 'finish-check-visited';
        done.textContent = '確認済み';
        heading.append(done);
        item.dataset.visited = 'true';
      }
      if (page) {
        item.type = 'button';
        item.title = issue.elementKey ? 'このページを開き、該当する要素を選択します' : 'このページを開きます';
        item.addEventListener('click', () => openIssue(at));
      }
      row.append(item);
      results.append(row);
    }
  }

  function openDialog() {
    const state = current();
    if (state.busy || !state.lecture || dialog.open) return;
    if (state.name !== lectureName) {
      lectureName = state.name;
      failure = '';
      radios[state.hasAudio ? 1 : 0].checked = true;
    }
    const back = opened && opened.report === result ? opened.at : null;
    hideTrail();
    dialog.showModal();
    paint();
    // 直前に開いた指摘の位置に戻す。
    const item = back === null ? null : results.querySelector(`[data-at="${back}"]`);
    if (item) { item.scrollIntoView({ block: 'nearest' }); item.focus?.({ preventScroll: true }); }
  }
  $('finish-check-open').addEventListener('click', openDialog);
  $('finish-check-trail-back').addEventListener('click', openDialog);
  trailNext.addEventListener('click', () => {
    if (!opened) return;
    const state = current();
    const issues = ordered(result);
    for (let at = opened.at + 1; at < issues.length; at++) if (pageOf(state, issues[at]) >= 0) { openIssue(at); return; }
  });
  $('finish-check-trail-close').addEventListener('click', hideTrail);
  $('finish-check-close').addEventListener('click', () => dialog.close());
  for (const radio of radios) radio.addEventListener('change', () => { failure = ''; paint(); });
  run.addEventListener('click', async () => {
    if (running || current().busy) return;
    running = true;
    failure = '';
    paint();
    const name = current().name;
    try {
      if (current().dirty && !await save()) throw new Error(saveError() || '変更を保存できませんでした。');
      const state = current();
      if (state.name !== name || state.dirty) throw new Error('講義の変更を保存してからチェックしてください。');
      const response = await fetch(`/api/lecture/finish-check?name=${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Editor': '1' },
        body: JSON.stringify({ revision: state.revision, silent: silent.checked }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'チェックを実行できませんでした。');
      result = data;
      visited = new Set();
      hideTrail();
      decorateSlideList();
    } catch (error) {
      if (current().name === name) failure = error.message;
    } finally {
      running = false;
      paint();
    }
  });
  return { sync() { paint(); paintTrail(); }, decorateSlideList };
}
