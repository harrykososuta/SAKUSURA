const $ = id => document.getElementById(id);
const API = '/api/html-reports';
const PAGE_SIZE = 20;
const WIDTH_KEY = 'sakusura.reportListWidth';
const DEFAULT_WIDTH = 520, MIN_LIST = 300, MIN_PREVIEW = 360;
const REPORT_MIME = 'application/x-sakusura-report';
const ZOOM_KEY = 'sakusura.reportZoom', SORT_KEY = 'sakusura.reportSort', DENSITY_KEY = 'sakusura.reportDensity';
const ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const SORTS = ['recent', 'oldest', 'title', 'file', 'folder'];
const stored = key => { try { return localStorage.getItem(key); } catch { return null; } };
const store = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
const dateFormat = new Intl.DateTimeFormat('ja-JP');
const normalized = value => value.normalize('NFKC').toLocaleLowerCase('ja');
const documentUrl = report => `${API}/document?id=${encodeURIComponent(report.id)}`;
const isFolderView = id => id !== 'all' && id !== 'unfiled';

function make(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}
function folderIcon() {
  const holder = document.createElement('span');
  holder.innerHTML = '<svg class="folder-icon" viewBox="0 0 26 22" aria-hidden="true"><path d="M2 18.5V4.5a2 2 0 0 1 2-2h6l3 3h9a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z"/><path d="M2 8h22"/></svg>';
  return holder.firstChild;
}

export async function setupReports({ request, showError }) {
  const params = new URLSearchParams(location.search);
  let reports = [], folders = [], page = 1, busy = false;
  let view = params.get('folder') || 'all';
  let selectedId = params.get('report');
  let dragging = null, dialogMode = null, dialogReport = null;
  let zoom = ZOOMS.includes(Number(stored(ZOOM_KEY))) ? Number(stored(ZOOM_KEY)) : 1;
  if (SORTS.includes(stored(SORT_KEY))) $('report-sort').value = stored(SORT_KEY);
  let compact = stored(DENSITY_KEY) === 'compact';

  const folderOf = id => folders.find(folder => folder.id === id);
  const selectedReport = () => reports.find(report => report.id === selectedId);
  const sortedFolders = () => [...folders].sort((a, b) => a.name.localeCompare(b.name, 'ja'));

  function writeLocation() {
    const url = new URL(location.href);
    url.searchParams.set('view', 'reports');
    if (view === 'all') url.searchParams.delete('folder'); else url.searchParams.set('folder', view);
    if (selectedId) url.searchParams.set('report', selectedId); else url.searchParams.delete('report');
    history.replaceState(history.state, '', url);
  }

  // ---- 一覧とプレビューの幅調節 ----
  const workspace = $('report-workspace'), splitter = $('report-splitter');
  const maxWidth = () => Math.max(MIN_LIST, workspace.clientWidth - MIN_PREVIEW - splitter.offsetWidth);
  function setWidth(value, save = true) {
    const width = Math.round(Math.min(Math.max(value, MIN_LIST), maxWidth()));
    workspace.style.setProperty('--report-list-width', `${width}px`);
    splitter.setAttribute('aria-valuemin', MIN_LIST);
    splitter.setAttribute('aria-valuemax', Math.round(maxWidth()));
    splitter.setAttribute('aria-valuenow', width);
    if (save) try { localStorage.setItem(WIDTH_KEY, String(width)); } catch {}
    return width;
  }
  const savedWidth = () => { try { return Number(localStorage.getItem(WIDTH_KEY)) || DEFAULT_WIDTH; } catch { return DEFAULT_WIDTH; } };
  const currentWidth = () => $('report-browser').getBoundingClientRect().width;
  splitter.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX, startWidth = currentWidth();
    splitter.setPointerCapture(event.pointerId);
    workspace.classList.add('is-resizing');
    const move = moveEvent => setWidth(startWidth + moveEvent.clientX - startX, false);
    const end = endEvent => {
      splitter.removeEventListener('pointermove', move);
      splitter.removeEventListener('pointerup', end);
      splitter.removeEventListener('pointercancel', end);
      workspace.classList.remove('is-resizing');
      setWidth(startWidth + endEvent.clientX - startX);
    };
    splitter.addEventListener('pointermove', move);
    splitter.addEventListener('pointerup', end);
    splitter.addEventListener('pointercancel', end);
  });
  splitter.addEventListener('dblclick', () => setWidth(DEFAULT_WIDTH));
  splitter.addEventListener('keydown', event => {
    const step = event.shiftKey ? 80 : 20;
    const next = { ArrowLeft: currentWidth() - step, ArrowRight: currentWidth() + step, Home: MIN_LIST, End: maxWidth() }[event.key];
    if (next == null) return;
    event.preventDefault();
    setWidth(next);
  });
  addEventListener('resize', () => setWidth(savedWidth(), false));
  setWidth(savedWidth(), false);

  // ---- ドラッグでフォルダーへ移動 ----
  function attachDrop(element, folderId) {
    element.addEventListener('dragover', event => {
      if (!dragging) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      element.classList.add('drop-target');
    });
    element.addEventListener('dragleave', event => { if (!element.contains(event.relatedTarget)) element.classList.remove('drop-target'); });
    element.addEventListener('drop', event => {
      if (!dragging) return;
      event.preventDefault();
      element.classList.remove('drop-target');
      const id = dragging;
      dragging = null;
      void moveReport(id, folderId);
    });
  }

  function renderFolders() {
    const nav = $('report-folders');
    nav.replaceChildren();
    const chip = (id, label, count, { folder = false } = {}) => {
      const button = make('button', `report-folder-chip${folder ? ' is-folder' : ''}`);
      button.type = 'button';
      button.dataset.folder = id;
      if (folder) button.append(folderIcon());
      const name = make('span', 'report-folder-name', label);
      name.title = label;
      button.append(name, make('small', 'tree-count', count));
      button.setAttribute('aria-label', `${label}、レポート${count}件`);
      if (view === id) button.setAttribute('aria-current', 'page');
      button.addEventListener('click', () => { view = id; page = 1; render(); writeLocation(); });
      if (id !== 'all') attachDrop(button, id === 'unfiled' ? null : id);
      nav.append(button);
    };
    chip('all', 'すべて', reports.length);
    chip('unfiled', '未分類', reports.filter(report => !report.folderId).length);
    for (const folder of sortedFolders()) chip(folder.id, folder.name, reports.filter(report => report.folderId === folder.id).length, { folder: true });
  }

  function visibleReports() {
    const query = normalized($('report-search').value.trim());
    const items = reports.filter(report => {
      if (view === 'unfiled' && report.folderId) return false;
      if (isFolderView(view) && report.folderId !== view) return false;
      return !query || normalized(`${report.title} ${report.fileName}`).includes(query);
    });
    const sort = $('report-sort').value;
    const byTitle = (a, b) => a.title.localeCompare(b.title, 'ja', { numeric: true });
    const folderName = report => folderOf(report.folderId)?.name ?? '\uffff';
    if (sort === 'title') items.sort(byTitle);
    else if (sort === 'file') items.sort((a, b) => a.fileName.localeCompare(b.fileName, 'ja', { numeric: true }));
    else if (sort === 'oldest') items.sort((a, b) => a.importedAt.localeCompare(b.importedAt));
    else if (sort === 'folder') items.sort((a, b) => folderName(a).localeCompare(folderName(b), 'ja') || byTitle(a, b));
    else items.sort((a, b) => b.importedAt.localeCompare(a.importedAt));
    return items;
  }

  function renderList() {
    const query = $('report-search').value.trim();
    const items = visibleReports();
    const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
    page = Math.min(page, pages);
    const offset = (page - 1) * PAGE_SIZE;
    const list = $('report-list');
    list.replaceChildren();
    let lastGroup;
    const grouped = $('report-sort').value === 'folder' && view === 'all';
    for (const report of items.slice(offset, offset + PAGE_SIZE)) {
      if (grouped && report.folderId !== lastGroup) {
        lastGroup = report.folderId;
        const head = list.insertRow();
        head.className = 'report-group';
        const cellHead = head.insertCell();
        cellHead.colSpan = 3;
        cellHead.append(folderIcon(), make('span', '', folderOf(report.folderId)?.name ?? '未分類'));
      }
      const row = list.insertRow();
      row.dataset.report = report.id;
      row.draggable = true;
      row.classList.toggle('is-active', report.id === selectedId);
      if (report.id === selectedId) row.setAttribute('aria-selected', 'true');
      row.title = report.fileName;
      const title = row.insertCell();
      title.className = 'report-title';
      const link = make('a', 'lecture-title-link', report.title);
      link.href = documentUrl(report);
      if (report.id === selectedId) link.setAttribute('aria-current', 'true');
      link.addEventListener('click', event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        select(report.id);
      });
      const meta = make('div', 'lecture-description');
      const folder = folderOf(report.folderId);
      if (view === 'all' && folder) {
        const badge = make('span', 'report-folder-badge');
        badge.append(folderIcon(), make('span', '', folder.name));
        meta.append(badge);
      }
      meta.append(make('span', '', report.fileName));
      title.append(link, meta);
      const date = row.insertCell();
      date.className = 'report-date';
      date.textContent = dateFormat.format(new Date(report.importedAt));
      const actions = row.insertCell();
      actions.className = 'report-row-actions';
      for (const [mode, label, path, danger] of [
        ['rename-report', 'レポート名を変更', '<path d="M4 16.2 5 12l8-8 3.1 3.1-8 8z"/><path d="m11.2 5.8 3 3"/>', false],
        ['delete-report', 'レポートを削除', '<path d="M4 6h12M8 6V4h4v2M6 6l1 10h6l1-10"/>', true],
      ]) {
        const button = make('button', `icon-button${danger ? ' danger-text' : ''}`);
        button.type = 'button';
        button.title = label;
        button.setAttribute('aria-label', `${report.title}：${label}`);
        button.innerHTML = `<svg viewBox="0 0 20 20" aria-hidden="true">${path}</svg>`;
        button.addEventListener('click', event => { event.stopPropagation(); openDialog(mode, report); });
        actions.append(button);
      }
      row.addEventListener('click', event => { if (!event.target.closest('a')) select(report.id); });
      row.addEventListener('dragstart', event => {
        dragging = report.id;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData(REPORT_MIME, report.id);
        row.classList.add('drag-source');
        workspace.classList.add('dragging-report');
      });
      row.addEventListener('dragend', () => {
        dragging = null;
        row.classList.remove('drag-source');
        workspace.classList.remove('dragging-report');
        for (const element of document.querySelectorAll('.drop-target')) element.classList.remove('drop-target');
      });
    }
    const location = view === 'all' ? 'すべてのレポート' : view === 'unfiled' ? '未分類' : folderOf(view)?.name ?? '';
    $('report-location').textContent = location;
    $('report-rename-folder').hidden = $('report-delete-folder').hidden = !isFolderView(view);
    $('report-count').textContent = `${items.length}件`;
    $('report-table-wrap').hidden = !items.length;
    $('report-table-wrap').classList.toggle('report-compact', compact);
    $('report-density').setAttribute('aria-pressed', String(compact));
    $('report-empty').hidden = !!items.length;
    $('report-empty-title').textContent = query ? 'レポートが見つかりません' : isFolderView(view) || view === 'unfiled' ? 'このフォルダーは空です' : 'レポートはまだありません';
    $('report-empty-help').textContent = query ? 'タイトルやファイル名の一部で検索できます。'
      : reports.length ? '一覧のレポートをフォルダーへドラッグするか、プレビュー上部の「フォルダー」から移動できます。'
      : '「HTMLを追加」から .html または .htm ファイルを選んでください。';
    $('report-pager').hidden = pages === 1;
    $('report-page-range').textContent = `${offset + 1}–${Math.min(offset + PAGE_SIZE, items.length)}件目 / ${items.length}件`;
    $('report-prev').disabled = page === 1;
    $('report-next').disabled = page === pages;
  }

  const frame = $('report-frame');
  // ---- 表示倍率：隔離した本文は書き換えず、表示枠ごと拡大・縮小する（幅に合わせて折り返し直る） ----
  function applyZoom() {
    for (const stage of document.querySelectorAll('.report-stage')) stage.style.setProperty('--report-zoom', zoom);
    $('report-zoom-reset').textContent = `${Math.round(zoom * 100)}%`;
    $('report-zoom-out').disabled = zoom === ZOOMS[0];
    $('report-zoom-in').disabled = zoom === ZOOMS.at(-1);
    for (const button of document.querySelectorAll('#report-viewer [data-zoom]')) {
      const step = Number(button.dataset.zoom);
      if (!step) button.textContent = `${Math.round(zoom * 100)}%`;
      button.disabled = (step < 0 && zoom === ZOOMS[0]) || (step > 0 && zoom === ZOOMS.at(-1));
    }
  }
  function setZoom(value) {
    zoom = value;
    store(ZOOM_KEY, String(zoom));
    applyZoom();
  }
  const stepZoom = step => setZoom(ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, ZOOMS.indexOf(zoom) + step))]);
  $('report-zoom-out').addEventListener('click', () => stepZoom(-1));
  $('report-zoom-in').addEventListener('click', () => stepZoom(1));
  $('report-zoom-reset').addEventListener('click', () => setZoom(1));
  // プレビュー表示中は Ctrl＋ホイール（プレビュー上部）／Ctrl＋＋−0 でもプレビューだけを拡大・縮小する。
  $('report-preview').addEventListener('wheel', event => {
    if (!event.ctrlKey || !selectedReport()) return;
    event.preventDefault();
    stepZoom(event.deltaY < 0 ? 1 : -1);
  }, { passive: false });
  addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || !selectedReport() || document.querySelector('dialog[open]:not(#report-viewer)')) return;
    if (event.target.matches?.('input,textarea,select')) return;
    const step = { '+': 1, ';': 1, '=': 1, '-': -1 }[event.key];
    if (step) { event.preventDefault(); stepZoom(step); }
    else if (event.key === '0') { event.preventDefault(); setZoom(1); }
  });
  applyZoom();
  function renderPreview() {
    const report = selectedReport();
    $('report-preview-header').hidden = $('report-stage').hidden = !report;
    $('report-preview-empty').hidden = !!report;
    if (!report) { frame.removeAttribute('src'); return; }
    $('report-preview-title').textContent = report.title;
    $('report-preview-title').title = report.fileName;
    const url = documentUrl(report);
    if (frame.getAttribute('src') !== url) frame.src = url;
    $('report-newtab').href = url;
    const move = $('report-move');
    move.replaceChildren(new Option('未分類', ''), ...sortedFolders().map(folder => new Option(folder.name, folder.id)));
    move.value = report.folderId ?? '';
  }

  function render() {
    if (isFolderView(view) && !folderOf(view)) view = 'all';
    if (selectedId && !selectedReport()) selectedId = null;
    renderFolders();
    renderList();
    renderPreview();
  }

  function select(id) {
    selectedId = id;
    render();
    writeLocation();
  }

  // 一覧にフォーカスがあるときは ↑↓ で前後のレポートへ。
  $('report-list').addEventListener('keydown', event => {
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const rows = [...$('report-list').rows];
    const index = rows.findIndex(row => row.dataset.report === selectedId);
    const next = rows[Math.min(rows.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)))];
    if (!next) return;
    event.preventDefault();
    select(next.dataset.report);
    $('report-list').querySelector(`tr[data-report="${next.dataset.report}"] a`)?.focus();
  });

  function setBusy(value) {
    busy = value;
    for (const id of ['report-import', 'report-refresh', 'report-new-folder', 'report-folder-submit', 'report-move']) $(id).disabled = value;
  }
  async function run(action) {
    if (busy) return false;
    setBusy(true);
    showError();
    $('library-status').textContent = '';
    try { await action(); return true; }
    catch (error) { showError(error.message); return false; }
    finally { setBusy(false); }
  }
  const apply = snapshot => { reports = snapshot.reports; folders = snapshot.folders; };
  const organize = body => request(`${API}/library`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Studio-Editor': '1' }, body: JSON.stringify(body),
  });

  async function moveReport(id, folderId) {
    const report = reports.find(item => item.id === id);
    if (!report || (report.folderId ?? null) === folderId) return;
    await run(async () => {
      apply(await organize({ op: 'move', ids: [id], folderId }));
      render();
      $('library-status').textContent = `「${report.title}」を${folderId ? `「${folderOf(folderId)?.name}」` : '未分類'}へ移動しました。`;
    });
  }
  $('report-move').addEventListener('change', event => {
    if (selectedId) void moveReport(selectedId, event.target.value || null);
  });

  const refresh = () => run(async () => { apply(await request(`${API}/library`)); render(); });

  // ---- 取り込み（開いているフォルダーへ入れる） ----
  const fileInput = $('report-file');
  $('report-import').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const [file] = fileInput.files;
    fileInput.value = '';
    if (!file) return;
    void run(async () => {
      const url = new URL(API, location.origin);
      url.searchParams.set('name', file.name);
      if (isFolderView(view)) url.searchParams.set('folder', view);
      const report = await request(url, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Studio-Editor': '1' }, body: file,
      });
      reports.push({ folderId: null, ...report });
      page = 1;
      $('report-search').value = '';
      $('report-sort').value = 'recent';
      if (view === 'unfiled' && report.folderId) view = 'all';
      selectedId = report.id;
      render();
      writeLocation();
      $('library-status').textContent = `「${report.title}」を追加しました。`;
    });
  });

  // ---- フォルダーの作成・名前変更・削除 ----
  const dialog = $('report-folder-dialog');
  function openDialog(mode, report) {
    dialogReport = report;
    openFolderDialog(mode);
  }
  function openFolderDialog(mode) {
    const folder = folderOf(view);
    const forReport = mode.endsWith('-report');
    if (forReport ? !dialogReport : mode !== 'create' && !folder) return;
    if (!forReport) dialogReport = null;
    dialogMode = mode;
    const count = folder ? reports.filter(report => report.folderId === folder.id).length : 0;
    const text = {
      create: ['フォルダーを作成', '作成する'],
      rename: ['フォルダーの名前を変更', '変更する'],
      delete: ['フォルダーを削除', '削除する'],
      'rename-report': ['レポート名を変更', '変更する'],
      'delete-report': ['レポートを削除', '削除する'],
    }[mode];
    const deleting = mode === 'delete' || mode === 'delete-report';
    $('report-folder-label-text').textContent = forReport ? 'レポート名' : 'フォルダー名';
    $('report-folder-name').maxLength = forReport ? 200 : 60;
    $('report-folder-title').textContent = text[0];
    $('report-folder-submit').textContent = text[1];
    $('report-folder-submit').classList.toggle('danger-fill', deleting);
    $('report-folder-label').hidden = deleting;
    $('report-folder-name').required = !deleting;
    $('report-folder-name').value = mode === 'rename' ? folder.name : mode === 'rename-report' ? dialogReport.title : '';
    $('report-folder-message').hidden = !deleting;
    $('report-folder-message').textContent = mode === 'delete' ? `「${folder.name}」を削除します。中のレポート${count}件は消えずに「未分類」へ移ります。`
      : mode === 'delete-report' ? `「${dialogReport.title}」をライブラリから削除します。ファイルは library/html-reports/trash/ に残ります。` : '';
    const error = dialog.querySelector('[data-error]');
    error.hidden = true; error.textContent = '';
    dialog.showModal();
    if (!deleting) $('report-folder-name').select();
  }
  $('report-new-folder').addEventListener('click', () => openFolderDialog('create'));
  $('report-rename-folder').addEventListener('click', () => openFolderDialog('rename'));
  $('report-delete-folder').addEventListener('click', () => openFolderDialog('delete'));
  $('report-rename').addEventListener('click', () => openDialog('rename-report', selectedReport()));
  $('report-delete').addEventListener('click', () => openDialog('delete-report', selectedReport()));
  // 一覧で選んでいるときは F2 で名前変更、Delete で削除。
  $('report-list').addEventListener('keydown', event => {
    if (!selectedReport()) return;
    if (event.key === 'F2') { event.preventDefault(); openDialog('rename-report', selectedReport()); }
    if (event.key === 'Delete') { event.preventDefault(); openDialog('delete-report', selectedReport()); }
  });
  dialog.querySelector('[data-close]').addEventListener('click', () => { if (!busy) dialog.close(); });
  $('report-folder-form').addEventListener('submit', async event => {
    event.preventDefault();
    const name = $('report-folder-name').value;
    const folder = folderOf(view);
    const body = dialogMode === 'create' ? { op: 'create-folder', name }
      : dialogMode === 'rename' ? { op: 'rename-folder', id: folder?.id, name }
      : dialogMode === 'rename-report' ? { op: 'rename-report', id: dialogReport?.id, title: name }
      : dialogMode === 'delete-report' ? { op: 'delete-report', id: dialogReport?.id }
      : { op: 'delete-folder', id: folder?.id };
    const done = await run(async () => {
      const result = await organize(body);
      apply(result);
      if (dialogMode === 'create') { view = result.created.id; page = 1; }
      if (dialogMode === 'delete') { view = 'unfiled'; page = 1; }
      render();
      writeLocation();
      $('library-status').textContent = {
        create: `フォルダー「${result.created?.name}」を作成しました。`,
        rename: 'フォルダーの名前を変更しました。',
        delete: 'フォルダーを削除しました。中のレポートは「未分類」へ移しました。',
        'rename-report': 'レポート名を変更しました。',
        'delete-report': `「${dialogReport?.title}」を削除しました。`,
      }[dialogMode];
    });
    if (done) dialog.close();
  });

  // ---- 大きく表示（従来の全画面ビューア） ----
  const viewer = $('report-viewer'), viewerFrame = viewer.querySelector('iframe');
  applyZoom();
  function openViewer(report) {
    if (!report) return;
    $('report-viewer-title').textContent = report.title;
    viewerFrame.src = documentUrl(report);
    viewer.showModal();
  }
  $('report-expand').addEventListener('click', () => openViewer(selectedReport()));
  for (const button of viewer.querySelectorAll('[data-zoom]')) {
    button.addEventListener('click', () => { const step = Number(button.dataset.zoom); if (step) stepZoom(step); else setZoom(1); });
  }
  viewer.addEventListener('close', () => viewerFrame.removeAttribute('src'));

  // ---- ポップアップ：別ウィンドウで開く（外部モニターへ移して映せる。拡大はそのウィンドウの Ctrl＋ホイール） ----
  function openPopup(report) {
    if (!report) return;
    const width = Math.min(1440, screen.availWidth - 40), height = Math.min(1000, screen.availHeight - 60);
    const left = Math.max(0, Math.round((screen.availWidth - width) / 2)), top = Math.max(0, Math.round((screen.availHeight - height) / 2));
    const popup = window.open(new URL(documentUrl(report), location.origin), `sakusura-report-${report.id}`, `popup=yes,width=${width},height=${height},left=${left},top=${top}`);
    if (!popup) showError('ポップアップがブロックされました。アドレスバー右端のアイコンから、このページのポップアップを許可してください。');
    else popup.focus();
  }
  $('report-popup').addEventListener('click', () => openPopup(selectedReport()));
  $('report-viewer-popup').addEventListener('click', () => { const report = selectedReport(); viewer.close(); openPopup(report); });
  // 一覧の行をダブルクリックしてもポップアップで開く。
  $('report-list').addEventListener('dblclick', event => {
    const row = event.target.closest('tr[data-report]');
    if (!row || event.target.closest('button')) return;
    event.preventDefault();
    openPopup(reports.find(report => report.id === row.dataset.report));
  });

  $('report-refresh').addEventListener('click', refresh);
  for (const [id, type] of [['report-search', 'input'], ['report-sort', 'change']]) {
    $(id).addEventListener(type, () => { page = 1; renderList(); });
  }
  $('report-sort').addEventListener('change', () => store(SORT_KEY, $('report-sort').value));
  $('report-density').addEventListener('click', () => {
    compact = !compact;
    store(DENSITY_KEY, compact ? 'compact' : 'normal');
    renderList();
  });
  for (const [id, step] of [['report-prev', -1], ['report-next', 1]]) {
    $(id).addEventListener('click', () => {
      page += step;
      renderList();
      $('report-table-wrap').scrollTop = 0;
    });
  }

  await refresh();
  // 選択中のレポートが見えるページを開く。
  const index = visibleReports().findIndex(report => report.id === selectedId);
  if (index >= PAGE_SIZE) { page = Math.floor(index / PAGE_SIZE) + 1; renderList(); }
  writeLocation();
}
