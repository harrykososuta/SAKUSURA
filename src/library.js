import { readSettings } from './settings.js';
import { setupShare, openShareExport } from './share-ui.js';
const $ = id => document.getElementById(id);
const make = (tag, className, text) => { const el = document.createElement(tag); if (className) el.className = className; if (text !== undefined) el.textContent = text; return el; };
let data = null, category = 'all', folderId = null, busy = false, folderMode = 'create', renameId = null, moving = [];
// カテゴリではない一覧（すべて・ごみ箱・共有で受け取った）。
const SPECIAL_VIEWS = ['all', 'trash', 'inbox'];
const selected = new Set(), selectedFolders = new Set(), selectedTrash = new Set();
let dragging = null, deleting = null, movingFolders = [], movingCategory = null;
function clearSelection(){ selected.clear();selectedFolders.clear();selectedTrash.clear();lectureSelectionAnchor = null; }
const openedLecture = new URLSearchParams(location.search).get('lecture');
const main = document.querySelector('main');
const RETURN_VIEW_KEY = 'sakusura-library-return';
const SLIDE_VIEW_KEY = 'sakusura-library-slide-view';
const FOLDER_PANEL_KEY = 'sakusura-library-folder-panel';
const narrowLayout = matchMedia('(max-width: 650px)');
const manuallyExpanded = new Set(), expandedPath = new Set();
const isTreeExpanded = key => manuallyExpanded.has(key) || expandedPath.has(key);
// 一覧は20件ずつのページに分ける。表示の密度（標準／コンパクト）は設定画面で選ぶ。
const PAGE_SIZE = 20;
let page = 1, searchScope = 'all', foldersOpen = null, includeDescendants = false;
let lectureSelectionAnchor = null, folderPanelPreference = null, undoMoveToken = null;
history.scrollRestoration = 'manual';
function applyDensity() { document.querySelector('.lecture-section').classList.toggle('is-compact', readSettings().libraryDensity === 'compact'); }
function folderIcon() {
  const holder = document.createElement('span');
  holder.innerHTML = '<svg class="folder-icon" viewBox="0 0 26 22" aria-hidden="true"><path d="M2 18.5V4.5a2 2 0 0 1 2-2h6l3 3h9a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z"/><path d="M2 8h22"/></svg>';
  return holder.firstChild;
}
const currentFolder = () => data?.folders.find(folder => folder.id === folderId);
const categoryInfo = id => data.categories.find(item => item.id === id);
const getFolder = id => data.folders.find(item => item.id === id);
const searchText = value => value.trim().normalize('NFKC').toLocaleLowerCase('ja');
function within(id, ancestor) {
  let folder = getFolder(id);
  while (folder) { if (folder.id === ancestor) return true; folder = getFolder(folder.parentId); }
  return false;
}
const childFolders = (parentId, categoryId) => data.folders.filter(item => item.parentId === parentId && item.category === categoryId).sort((a,b) => a.name.localeCompare(b.name,'ja'));
function folderCount(id) { return data.lectures.filter(item => item.folderId && within(item.folderId, id)).length; }
function color(element, id) {
  element.dataset.categoryColor = id;
  element.style.setProperty('--category-color', categoryInfo(id)?.color ?? '#738097');
}
function showError(message = '') {
  $('library-error').textContent = message; $('library-error').hidden = !message;
  const active = document.querySelector('dialog[open] [data-error]');
  if (active) { active.textContent = message; active.hidden = !message; }
}
async function request(url, options) {
  let response;
  try { response = await fetch(url, { cache: 'no-store', ...options }); }
  catch { throw new Error('スタジオに接続できません。起動ターミナルを確認してください。'); }
  let value;
  try { value = await response.json(); } catch { throw new Error('一覧を読み込めません。スタジオを再起動してください。'); }
  if (!response.ok) throw Object.assign(new Error(value.error || '操作に失敗しました。一覧を更新してください。'), { status: response.status });
  return value;
}
async function refresh() {
  const next = await request('/api/library');
  if (next.revision !== data?.revision) dismissMoveNotice();
  data = next;
  if (folderId && !getFolder(folderId)) folderId = null;
  if (!SPECIAL_VIEWS.includes(category) && !categoryInfo(category)) category = 'all';
  for (const name of selected) if (!data.lectures.some(item => item.name === name)) selected.delete(name);
  for(const id of selectedFolders)if(!getFolder(id))selectedFolders.delete(id);
  for(const id of selectedTrash)if(!(data.trash??[]).some(item=>item.id===id))selectedTrash.delete(id);
  render();
}
function searchScopes() {
  if (folderId) return ['folder', 'category', 'all'];
  return categoryInfo(category) ? ['category', 'all'] : ['all'];
}
function viewState() {
  return { category, folderId, query: $('search').value, searchScope, sort: $('sort').value, page, scroll: main.scrollTop, foldersOpen, includeDescendants };
}
function writeLocation(push = false) {
  const url = new URL(location.href);
  for (const key of ['category', 'folder', 'view']) url.searchParams.delete(key);
  if (category === 'trash' || category === 'inbox') url.searchParams.set('view', category);
  else if (category !== 'all') url.searchParams.set('category', category);
  if (folderId) url.searchParams.set('folder', folderId);
  history[push ? 'pushState' : 'replaceState']({ library: viewState() }, '', url);
}
function saveHistory() {
  if (data) history.replaceState({ library: viewState() }, '');
}
function returnView(params) {
  if (['category', 'folder', 'view'].some(key => params.has(key))) return null;
  try {
    if (params.get('from') === 'reports') return JSON.parse(sessionStorage.getItem(SLIDE_VIEW_KEY))?.view;
    if (params.get('from') !== 'library' || !openedLecture) return null;
    const saved = JSON.parse(sessionStorage.getItem(RETURN_VIEW_KEY));
    return saved?.lecture === openedLecture ? saved.view : null;
  } catch { return null; }
}
function bindLectureLink(link, href, name) {
  const url = new URL(href, location.origin);
  url.searchParams.set('from', 'library');
  link.href = url;
  link.onclick = () => {
    saveHistory();
    try { sessionStorage.setItem(RETURN_VIEW_KEY, JSON.stringify({ lecture: name, view: viewState() })); } catch {}
  };
}
function restoreView() {
  const params = new URLSearchParams(location.search);
  const saved = history.state?.library ?? returnView(params);
  const requested = saved?.category ?? params.get('view') ?? params.get('category');
  const folder = ['trash', 'inbox'].includes(requested) ? null : getFolder(saved?.folderId ?? params.get('folder'));
  folderId = folder?.id ?? null;
  category = folder?.category ?? (SPECIAL_VIEWS.includes(requested) || categoryInfo(requested) ? requested : 'all');
  $('search').value = saved?.query ?? '';
  $('sort').value = ['updated', 'title', 'number'].includes(saved?.sort) ? saved.sort : readSettings().librarySort;
  const scopes = searchScopes();
  searchScope = scopes.includes(saved?.searchScope) ? saved.searchScope : scopes[0];
  foldersOpen = saved?.foldersOpen ?? null;
  includeDescendants = saved?.includeDescendants === true;
  page = Number.isSafeInteger(saved?.page) && saved.page > 0 ? saved.page : 1;
  if (!saved && openedLecture && category !== 'trash') {
    const index = filteredLectures().findIndex(item => item.name === openedLecture);
    if (index >= 0) page = Math.floor(index / PAGE_SIZE) + 1;
  }
  clearSelection(); revealFolderPath(); render();
  showCurrentTreeRow();
  main.scrollTop = saved?.scroll ?? 0;
  writeLocation();
}
function revealFolderPath() {
  expandedPath.clear();
  if (categoryInfo(category)) expandedPath.add(`category:${category}`);
  const current = currentFolder();
  if (!current) return;
  for (let folder = getFolder(current.parentId); folder; folder = getFolder(folder.parentId)) expandedPath.add(folder.id);
}
function navigate(nextCategory = 'all', nextFolder = null) {
  saveHistory();
  category = nextCategory; folderId = nextFolder; page = 1; clearSelection(); revealFolderPath(); $('search').value = ''; showError(); $('library-status').textContent = '';
  searchScope = searchScopes()[0];
  foldersOpen = null; includeDescendants = false;
  render();
  showCurrentTreeRow();
  main.scrollTop = 0;
  writeLocation(true);
}
function setFolderPanel() {
  const open = folderPanelPreference ?? !narrowLayout.matches;
  $('slide-folders').hidden = !open;
  $('category-tabs').hidden = open;
  $('toggle-slide-folders').setAttribute('aria-expanded', String(open));
  if (data) {
    if (open) showCurrentTreeRow();
    else renderTabs();
  }
}
function navigateFromTree(nextCategory, nextFolder = null) {
  navigate(nextCategory, nextFolder);
  $('folder-tree').querySelector('[aria-current="page"]')?.focus({ preventScroll: true });
}
function treeButton(label, count, onClick, { active = false, categoryId = null, folder = null } = {}) {
  const button = make('button', `tree-button${folder ? '' : ' category-root'}`);
  if (folder) {
    button.dataset.folder = folder.id;
    button.append(folderIcon());
    button.classList.toggle('is-selected', selectedFolders.has(folder.id));
  } else {
    const dot = make('span', 'category-dot');
    color(dot, categoryId);
    button.dataset.category = categoryId;
    button.classList.toggle('in-current-category', category === categoryId);
    button.append(dot);
  }
  const name = make('span', 'tree-label', label);
  name.title = label;
  button.setAttribute('aria-label', `${label}、スライド${count}件`);
  button.append(name, make('small', 'tree-count', count));
  if (active) button.setAttribute('aria-current', 'page');
  button.addEventListener('click', onClick);
  if(folder)attachDrag(button,{folders:[folder.id],lectures:[]});
  attachDrop(button,()=>({category:folder?.category??categoryId,folderId:folder?.id??null}));
  return button;
}
function setExpanded(item, key, open) {
  if (open) manuallyExpanded.add(key);
  else {
    manuallyExpanded.delete(key);
    expandedPath.delete(key);
  }
  item.querySelector(':scope > .tree-row > .tree-toggle').setAttribute('aria-expanded', String(open));
  item.querySelector(':scope > .tree-children').hidden = !open;
}
function treeNode(key, button, folders) {
  const item = make('div', 'tree-item'), row = make('div', 'tree-row'), toggle = make('button', 'tree-toggle'), group = make('div', 'tree-children');
  const open = folders.length > 0 && isTreeExpanded(key);
  group.hidden = !open;
  if (folders.length) {
    group.id = `children-${key}`;
    toggle.setAttribute('aria-controls', group.id);
    toggle.setAttribute('aria-expanded', String(open)); toggle.setAttribute('aria-label', `${button.querySelector('.tree-label').textContent}の中を開閉`);
    toggle.addEventListener('click', () => setExpanded(item, key, !isTreeExpanded(key)));
    // ドラッグ中に閉じたフォルダーの上で止めると開く。
    let timer = null; const stop = () => { clearTimeout(timer); timer = null; };
    button.addEventListener('dragover', () => { if (dragging && !isTreeExpanded(key) && !timer) timer = setTimeout(() => setExpanded(item, key, true), 600); });
    button.addEventListener('dragleave', stop); button.addEventListener('drop', stop);
  } else { toggle.disabled = true; toggle.tabIndex = -1; toggle.setAttribute('aria-hidden', 'true'); }
  for (const folder of folders) group.append(folderNode(folder));
  row.append(toggle, button); item.append(row, group); return item;
}
function folderNode(folder) {
  const button = treeButton(folder.name, folderCount(folder.id), event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey) { if (selectedFolders.has(folder.id)) selectedFolders.delete(folder.id); else selectedFolders.add(folder.id); renderTree(); renderLectures(); return; }
    navigateFromTree(folder.category, folder.id);
  }, { folder, active: folderId === folder.id });
  return treeNode(folder.id, button, childFolders(folder.id, folder.category));
}
function renderTree() {
  const shortcut = (id, label, count) => {
    const button = tabButton(label, count, () => navigateFromTree(id), { active: category === id });
    button.classList.add('tree-shortcut');
    return button;
  };
  const all = shortcut('all', 'すべてのスライド', data.lectures.length);
  const special = make('div', 'tree-shortcut-group');
  const inbox = shortcut('inbox', '共有で受け取った', data.lectures.filter(item => item.share?.inbox).length);
  const trash = shortcut('trash', 'ごみ箱', (data.trash ?? []).length);
  attachDrop(trash, () => ({ trash: true }));
  special.append(inbox, trash);
  const categories = data.categories.map(item => treeNode(`category:${item.id}`, treeButton(
    item.name, data.lectures.filter(lecture => lecture.category === item.id).length,
    () => navigateFromTree(item.id), { categoryId: item.id, active: category === item.id && !folderId }
  ), childFolders(null, item.id)));
  $('folder-tree').replaceChildren(all, ...categories, special);
}
function showCurrentTreeRow() {
  const panel = $('slide-folders');
  const current = panel.querySelector('[aria-current="page"]');
  if (!current?.offsetParent) return;
  const top = current.offsetTop - panel.querySelector('.folder-panel-heading').offsetHeight;
  const bottom = current.offsetTop + current.offsetHeight - panel.clientHeight;
  if (panel.scrollTop > top) panel.scrollTop = top;
  else if (panel.scrollTop < bottom) panel.scrollTop = bottom;
}
function tabButton(label, count, onClick, { active = false, categoryId = null } = {}) {
  const button = make('button', 'category-tab');
  if (categoryId) { const dot = make('span', 'category-dot'); color(dot, categoryId); button.dataset.category = categoryId; button.append(dot); attachDrop(button, () => ({ category: categoryId, folderId: null })); }
  else button.append(make('span', '', '▤'));
  button.append(make('span', '', label), make('small', '', count));
  if (active) button.setAttribute('aria-current', 'page');
  button.addEventListener('click', onClick);
  return button;
}
function renderTabs() {
  const trash = tabButton('ごみ箱', (data.trash ?? []).length, () => navigate('trash'), { active: category === 'trash' }); trash.id = 'trash-nav'; trash.classList.add('tab-trash'); attachDrop(trash, () => ({ trash: true }));
  // 共有で受け取った講義の受け取り箱。講義のカテゴリは送り主のまま変えず、「整理」で移すとここから外れる（share.json の inbox）。
  const inbox = tabButton('共有で受け取った', data.lectures.filter(item => item.share?.inbox).length, () => navigate('inbox'), { active: category === 'inbox' }); inbox.id = 'inbox-nav'; inbox.classList.add('tab-inbox');
  const tabs = $('category-tabs');
  tabs.replaceChildren(tabButton('すべてのスライド', data.lectures.length, () => navigate(), { active: category === 'all' }), ...data.categories.map(item => tabButton(item.name, data.lectures.filter(lecture => lecture.category === item.id).length, () => navigate(item.id), { categoryId: item.id, active: category === item.id })), inbox, trash);
  if (tabs.scrollWidth > tabs.clientWidth) {
    const visible = tabs.getBoundingClientRect();
    const active = tabs.querySelector('[aria-current="page"]').getBoundingClientRect();
    if (active.left < visible.left) tabs.scrollLeft += active.left - visible.left - 8;
    else if (active.right > visible.right) tabs.scrollLeft += active.right - visible.right + 8;
  }
}
function renderBreadcrumbs() {
  const crumbs = [{ text: 'すべてのスライド', category: 'all', folder: null }];
  if (category !== 'all') crumbs.push({ text: category==='trash'?'ごみ箱':category==='inbox'?'共有で受け取った':categoryInfo(category).name, category, folder: null });
  const path = []; let current = currentFolder();
  while (current) { path.unshift({ text: current.name, category, folder: current.id }); current = getFolder(current.parentId); }
  crumbs.push(...path); $('breadcrumbs').replaceChildren();
  const query = $('search').value.trim();
  $('library-up').disabled = category === 'all' && !query;
  if (query) crumbs.push({ text: `「${query}」の検索結果`, search: true });
  for (const [index, crumb] of crumbs.entries()) {
    if (index) $('breadcrumbs').append(make('span', 'crumb-sep', '›'));
    const last = index === crumbs.length - 1;
    const button = make('button', last ? 'crumb-current' : 'crumb', crumb.text);
    if (last) button.setAttribute('aria-current', 'location');
    if (!crumb.search) button.addEventListener('click', () => navigate(crumb.category, crumb.folder));
    if(!crumb.search&&!SPECIAL_VIEWS.includes(crumb.category))attachDrop(button,()=>({category:crumb.category,folderId:crumb.folder}));
    $('breadcrumbs').append(button);
  }
}
function visibleFolders(){ return SPECIAL_VIEWS.includes(category)||$('search').value.trim()?[]:childFolders(folderId,category); }
function folderItem(folder) {
  const row = make('li', 'folder-item');
  row.dataset.folderRow = folder.id;
  attachDrag(row, { folders: [folder.id], lectures: [] });
  attachDrop(row, () => ({ category: folder.category, folderId: folder.id }));
  const check = make('input');
  check.type = 'checkbox';
  check.checked = selectedFolders.has(folder.id);
  check.setAttribute('aria-label', `${folder.name}を選択`);
  check.addEventListener('change', () => { if (check.checked) selectedFolders.add(folder.id); else selectedFolders.delete(folder.id); renderTree(); renderSelection(); });
  const link = make('a', 'folder-open');
  color(link, folder.category);
  link.href = `/library?category=${encodeURIComponent(folder.category)}&folder=${encodeURIComponent(folder.id)}`; link.append(folderIcon(), make('span','',folder.name));
  link.addEventListener('click', event => { if (event.ctrlKey || event.metaKey || event.shiftKey) return; event.preventDefault(); navigate(folder.category, folder.id); });
  const move = make('button', 'folder-move', '整理');
  move.setAttribute('aria-label', `${folder.name}の移動先を変更`);
  move.addEventListener('click', () => openMove([], [folder.id]));
  row.append(check, link, make('span', 'folder-lecture-count', `${folderCount(folder.id)}件`), move);
  return row;
}
function renderFolders(folders, lectureCount) {
  const list = $('folder-list');
  const open = folders.length > 0 && (foldersOpen ?? (folders.length <= 4 || !lectureCount));
  $('folder-section').hidden = !folders.length;
  $('folder-list-toggle').setAttribute('aria-expanded', String(open));
  $('folder-list-count').textContent = `${folders.length}個`;
  $('folder-selection').hidden = !open;
  const scroll = list.scrollTop;
  list.hidden = !open;
  list.replaceChildren(...(open ? folders.map(folderItem) : []));
  list.scrollTop = scroll;
}
function renderSearchScope() {
  const scope = $('search-scope'), scopes = searchScopes();
  if (!scopes.includes(searchScope)) searchScope = scopes[0];
  for (const option of scope.options) option.hidden = option.disabled = !scopes.includes(option.value);
  scope.value = searchScope;
  scope.hidden = scopes.length === 1;
}
function filteredLectures() {
  const query = searchText($('search').value);
  const list = data.lectures.filter(item => {
    if (category === 'inbox') { if (!item.share?.inbox) return false; }
    else if (category !== 'all' && (!query || searchScope !== 'all')) {
      if (item.category !== category) return false;
      if (!query && !includeDescendants && item.folderId !== folderId) return false;
      if (!query && includeDescendants && folderId && !within(item.folderId, folderId)) return false;
      if (query && searchScope === 'folder' && !within(item.folderId, folderId)) return false;
    }
    return !query || searchText(`${item.title} ${item.number} #${String(item.number).padStart(2,'0')} ${item.description} ${item.folderPath} ${item.name}`).includes(query);
  });
  if (category === 'inbox' && $('sort').value === 'updated') return list.sort((a,b) => String(b.share.importedAt).localeCompare(String(a.share.importedAt)));
  return list.sort((a,b) => $('sort').value === 'title' ? a.title.localeCompare(b.title,'ja') : $('sort').value === 'number' ? String(a.number).localeCompare(String(b.number),'ja',{ numeric:true }) : b.updatedAt - a.updatedAt);
}
function pageItems() {
  const allLectures = filteredLectures(), total = allLectures.length, pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  page = Math.min(Math.max(1, page), pages);
  const start = (page - 1) * PAGE_SIZE;
  return { lectures: allLectures.slice(start, start + PAGE_SIZE), total, pages, start };
}
function goToPage(next) { page = next; renderLectures(); main.scrollTop = 0; saveHistory(); }
function renderPager({ total, pages, start }) {
  $('pager').hidden = pages <= 1; if (pages <= 1) return;
  $('pager-range').textContent = `${start + 1}–${Math.min(start + PAGE_SIZE, total)}件目 / ${total}件`;
  const button = (label, target, { current = false, aria } = {}) => {
    const el = make('button', '', label); el.type = 'button'; el.disabled = target < 1 || target > pages;
    if (aria) el.setAttribute('aria-label', aria);
    if (current) { el.setAttribute('aria-current', 'page'); el.disabled = false; } else el.addEventListener('click', () => goToPage(target));
    return el;
  };
  const numbers = [];
  for (let n = 1; n <= pages; n++) {
    if (n === 1 || n === pages || Math.abs(n - page) <= 1) numbers.push(button(String(n), n, { current: n === page, aria: `${n}ページ目` }));
    else if (numbers.at(-1)?.className !== 'pager-gap') numbers.push(make('span', 'pager-gap', '…'));
  }
  $('pager-pages').replaceChildren(button('‹ 前へ', page - 1, { aria: '前のページ' }), ...numbers, button('次へ ›', page + 1, { aria: '次のページ' }));
}
function selectLectureRange(name, visible) {
  const start = visible.findIndex(item => item.name === lectureSelectionAnchor);
  const end = visible.findIndex(item => item.name === name);
  if (start < 0) {
    selected.add(name);
    lectureSelectionAnchor = name;
  } else {
    for (const item of visible.slice(Math.min(start, end), Math.max(start, end) + 1)) selected.add(item.name);
  }
}
function syncLectureSelection(visible) {
  for (const row of $('lecture-list').rows) row.querySelector('.check-cell input').checked = selected.has(row.dataset.lecture);
  renderSelection(visible);
}
function renderListScope(total) {
  const scoped = !!categoryInfo(category) && !searchText($('search').value);
  $('list-scope').hidden = !scoped;
  $('result-count').hidden = scoped;
  $('result-count').textContent = `${total}件`;
  if (!scoped) return;
  const lectures = data.lectures.filter(item => item.category === category);
  const directCount = lectures.filter(item => item.folderId === folderId).length;
  const branchCount = folderId ? folderCount(folderId) : lectures.length;
  $('scope-direct').textContent = `直下 ${directCount}件`;
  $('scope-descendants').textContent = `配下を含む ${branchCount}件`;
  $('scope-direct').setAttribute('aria-pressed', String(!includeDescendants));
  $('scope-descendants').setAttribute('aria-pressed', String(includeDescendants));
}
function renderLectures() {
  if (category === 'trash') {
    renderListScope(0);
    renderFolders([], 0);
    $('search-everywhere').hidden = true;
    $('pager').hidden = true;
    renderTrash();
    return;
  }
  const info = pageItems(), folders = visibleFolders();
  renderFolders(folders, info.total);
  $('lecture-list').replaceChildren();
  for (const item of info.lectures) {
    const tr = make('tr'); attachDrag(tr,{lectures:[item.name],folders:[]});tr.dataset.lecture = item.name; tr.dataset.current = String(item.name === openedLecture);
    const checkCell = make('td','check-cell'), check = make('input'); check.type = 'checkbox'; check.checked = selected.has(item.name); check.setAttribute('aria-label', `${item.title}を選択`);
    check.addEventListener('click', event => {
      if (event.shiftKey) selectLectureRange(item.name, info.lectures);
      else {
        if (check.checked) selected.add(item.name);
        else selected.delete(item.name);
        lectureSelectionAnchor = item.name;
      }
      syncLectureSelection(info.lectures);
    });
    checkCell.append(check);
    const htmlDeck = item.format === 'html', playUrl = htmlDeck ? `/html-slides?name=${encodeURIComponent(item.name)}` : `/?lecture=${encodeURIComponent(item.name)}`;
    const title = make('td','lecture-title-cell'), link = make('a','lecture-title-link', item.title);
    const editUrl = `/editor?lecture=${encodeURIComponent(item.name)}`;
    if (htmlDeck) link.href = playUrl;
    else bindLectureLink(link, editUrl, item.name);
    tr.addEventListener('click', event => {
      const modified = event.ctrlKey || event.metaKey || event.shiftKey;
      if (event.target.closest('button, input, a') && !(modified && event.target.closest('.lecture-title-link'))) return;
      if (modified) event.preventDefault();
      if (event.shiftKey) selectLectureRange(item.name, info.lectures);
      else {
        const deselect = modified && selected.has(item.name);
        if (!modified) {
          clearSelection();
          renderTree();
          for (const input of $('folder-list').querySelectorAll('input:checked')) input.checked = false;
        }
        if (deselect) selected.delete(item.name);
        else selected.add(item.name);
        lectureSelectionAnchor = item.name;
      }
      syncLectureSelection(info.lectures);
    });
    tr.addEventListener('dblclick', event => {
      if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.target.closest('button, input, a')) link.click();
    });
    link.title = item.description || item.title;
    const meta = make('div','lecture-meta');
    if (item.number) meta.append(make('span','lecture-number',`#${String(item.number).padStart(2,'0')}`));
    if (item.demo) meta.append(make('span','','動作確認デモ'));
    if (htmlDeck) meta.append(make('span','','HTMLスライド'));
    if (item.share) { const from = make('span','share-mark',`受け取り：${item.share.author || '送り主不明'} · v${item.share.revision}`); from.title = `共有ID ${item.share.id}（${new Date(item.share.importedAt).toLocaleString('ja-JP')} に取り込み）`; meta.append(from); }
    if (item.name === openedLecture) meta.append(make('span','current-mark','開いていたスライド'));
    title.append(link,make('div','lecture-description',item.description),meta);
    const place = make('td','location-cell'), cat = make('strong'), dot = make('span','category-dot'); color(dot,item.category);
    cat.append(dot,document.createTextNode(categoryInfo(item.category)?.name ?? 'カテゴリ未設定')); place.append(cat, make('span','',item.folderPath || 'カテゴリ直下'));
    const pages = make('td','pages-column',`${item.slides}枚`), date = make('td','date-column',new Date(category === 'inbox' ? item.share.importedAt : item.updatedAt).toLocaleDateString('ja-JP'));
    const actions = make('td','slide-row-actions'), buttons = make('div','row-actions');
    const play = make('a','','再生'), edit = make('a','edit-action','編集');
    if (htmlDeck) play.href = playUrl;
    else {
      bindLectureLink(play, playUrl, item.name);
      bindLectureLink(edit, editUrl, item.name);
    }
    const move = make('button','','整理'); move.dataset.move = item.name; move.setAttribute('aria-label',`${item.title}の移動先を変更`); move.addEventListener('click',()=>openMove([item.name]));
    const share = make('button','','共有'); share.setAttribute('aria-label',`${item.title}を共有ファイル（ZIP）に書き出す`); share.title = '共有ファイル（ZIP）に書き出して、ほかのSAKUSURAへ渡す'; share.addEventListener('click',()=>openShareExport({ kind: 'lecture', name: item.name, title: item.title, format: item.format, share: item.share }));
    buttons.append(play); if (!htmlDeck) buttons.append(edit); buttons.append(move, share); actions.append(buttons); tr.append(checkCell,title,place,pages,date,actions); $('lecture-list').append(tr);
  }
  const searching = !!$('search').value.trim();
  renderListScope(info.total);
  $('empty-state').hidden = !!info.total;
  $('empty-title').textContent = searching ? 'スライドが見つかりません' : category === 'inbox' ? '共有で受け取ったスライドはありません' : 'この場所にスライドはありません';
  if (searching) {
    $('empty-description').textContent = searchScopes().length > 1 ? '検索語か検索範囲を変更してください。' : '検索語を変更してください。';
  } else if (category === 'inbox') {
    $('empty-description').textContent = '「取り込む」から共有ファイル（ZIP）を選ぶと、ここに届きます。「整理」で自分のカテゴリ・フォルダーへ移すと、ここから外れます。';
  } else {
    $('empty-description').textContent = folders.length ? '上のフォルダーを開いてスライドを探せます。' : '別のカテゴリやフォルダーを開いてください。';
  }
  $('search-everywhere').hidden = !searching || !!info.total || searchScope === 'all';
  renderPager(info); renderSelection(info.lectures, folders);
}
function updateSelectAll(id, total, checked) {
  const check = $(id);
  check.checked = total > 0 && checked === total;
  check.indeterminate = checked > 0 && checked < total;
  check.disabled = !total;
}
function renderSelection(visible = category === 'trash' ? filteredTrash() : pageItems().lectures, folders = visibleFolders()) {
  const trash = category === 'trash';
  const checked = trash ? visible.filter(item => selectedTrash.has(item.id)).length : visible.filter(item => selected.has(item.name)).length;
  const count = trash ? selectedTrash.size : selected.size + selectedFolders.size;
  updateSelectAll('select-all', visible.length, checked);
  updateSelectAll('select-all-folders', folders.length, folders.filter(item => selectedFolders.has(item.id)).length);
  $('selection-actions').hidden=!count;$('selection-count').textContent=`${count}件を選択中`;
  $('move-selected').hidden=trash;$('delete-selected').hidden=trash;$('restore-selected').hidden=!trash;$('purge-selected').hidden=!trash;$('empty-trash').hidden=!trash||!(data.trash??[]).length;
  const categories=new Set([...data.lectures.filter(item=>selected.has(item.name)).map(item=>item.category),...data.folders.filter(item=>selectedFolders.has(item.id)).map(item=>item.category)]);
  $('move-selected').disabled=busy||selectedFolders.size>0&&categories.size>1;
}
function render() {
  if (!data) return;
  const folder = currentFolder();
  $('rename-folder').hidden = !folder;
  $('delete-folder').hidden = !folder; $('new-folder').hidden=SPECIAL_VIEWS.includes(category)&&category!=='all';
  $('location-heading').textContent=category==='trash'?'元のカテゴリ':'保存場所';$('content-heading').textContent=category==='trash'?'内容':'枚数';$('date-heading').textContent=category==='trash'?'削除日':category==='inbox'?'受け取り日':'更新日';
  $('select-all').setAttribute('aria-label', category === 'trash' ? '表示中の復元対象をすべて選択' : 'このページのスライドをすべて選択');
  $('total-count').textContent = `スライド ${data.lectures.length}件 · フォルダー ${data.folders.length}個`;
  const opened = data.lectures.find(item=>item.name===openedLecture);
  $('return-link').hidden=!data.lectures.length;
  // メインメニューの「編集」：開いていたスライドがあれば、そのスライドの編集へ戻る。
  const returnLink = $('return-link'), playLink = $('nav-play-link');
  if (opened) bindLectureLink(returnLink, `/editor?lecture=${encodeURIComponent(opened.name)}`, opened.name);
  else { returnLink.href = '/editor'; returnLink.onclick = null; }
  $('return-link').title = opened ? `開いていたスライド（${opened.title}）の編集へ戻る` : '編集画面を開く';
  // メインメニューの「再生」：開いていたスライドがあればその再生画面、なければ最近更新したスライド。
  if (opened && opened.format !== 'html') bindLectureLink(playLink, `/?lecture=${encodeURIComponent(opened.name)}`, opened.name);
  else { playLink.href = opened ? `/html-slides?name=${encodeURIComponent(opened.name)}` : '/player'; playLink.onclick = null; }
  playLink.title = opened ? `開いていたスライド（${opened.title}）を再生` : '再生画面を開く';
  renderTabs(); renderTree(); renderBreadcrumbs(); renderSearchScope(); renderLectures();
}
function setBusy(value) {
  busy = value;
  for (const id of ['folder-submit','move-submit','delete-submit','new-folder','rename-folder','delete-folder','move-selected','delete-selected','restore-selected','purge-selected','purge-submit','empty-trash','refresh','undo-move']) $(id).disabled = value;
  if ($('move-dialog').open) updateMoveChoice();
}
function dismissMoveNotice() {
  undoMoveToken = null;
  $('move-notice').hidden = true;
}
async function change(body) {
  setBusy(true); showError();
  try {
    data = await request('/api/library', { method:'POST', headers:{'Content-Type':'application/json','X-Studio-Editor':'1'}, body:JSON.stringify({ ...body, revision:data.revision }) });
    dismissMoveNotice();
    try { localStorage.setItem('sakusura-library-updated',String(Date.now())); } catch {}
    return data;
  } catch (error) {
    if (error.status === 409) {
      if (body.op === 'undo-move') dismissMoveNotice();
      try {
        await refresh();
        if ($('move-dialog').open) renderMoveTargets($('move-target').value);
      } catch {}
    }
    showError(error.message); return null;
  } finally { setBusy(false); }
}
async function performMove(body, destination) {
  const result = await change(body);
  if (!result) return;
  if ($('move-dialog').open) $('move-dialog').close();
  clearSelection();
  revealFolderPath();
  render();
  $('library-status').textContent = '';
  undoMoveToken = result.undoMoveToken ?? null;
  const count = body.lectures.length + (body.folders?.length ?? 0);
  $('move-status').textContent = `${count}件を「${destination}」に移動しました。`;
  $('undo-move').hidden = !undoMoveToken;
  $('move-notice').hidden = false;
}
function fillParents(id, preferred = null) {
  $('folder-parent').replaceChildren();
  const root = make('option','', 'カテゴリ直下'); root.value = ''; $('folder-parent').append(root);
  for (const folder of data.folders.filter(item=>item.category===id).sort((a,b)=>a.path.localeCompare(b.path,'ja'))) {
    const option = make('option','',folder.path); option.value=folder.id; $('folder-parent').append(option);
  }
  if (preferred && getFolder(preferred)?.category===id) $('folder-parent').value=preferred;
}
function openFolderDialog(rename = false) {
  if (!data || busy) return;
  folderMode=rename?'rename':'create'; renameId=rename?folderId:null; $('folder-form').reset();
  $('folder-dialog-title').textContent=rename?'フォルダー名を変更':'フォルダーを作成'; $('folder-submit').textContent=rename?'変更を保存':'作成する';
  $('folder-location-fields').hidden=rename; $('folder-category').disabled=rename; $('folder-parent').disabled=rename;
  $('folder-category').replaceChildren();
  const empty=make('option','','カテゴリを選択'); empty.value=''; $('folder-category').append(empty);
  for (const item of data.categories) { const option=make('option','',item.name); option.value=item.id; $('folder-category').append(option); }
  $('folder-category').value=category==='all'?'':category; fillParents($('folder-category').value,folderId);
  $('folder-name').value=rename?currentFolder().name:'';
  $('folder-dialog').querySelector('[data-error]').hidden=true; $('folder-dialog').showModal(); $('folder-name').focus();
}
function renderMoveTargets(preferred) {
  const select = $('move-target');
  const query = searchText($('move-search').value);
  const categories = data.categories.filter(item => movingFolders.length
    ? item.id === movingCategory : item.id !== 'other' || movingCategory === 'other');
  categories.sort((a, b) => Number(b.id === movingCategory) - Number(a.id === movingCategory));
  select.replaceChildren();
  const addOption = (parent, value, label, categoryId = '') => {
    if (!searchText(label).includes(query)) return;
    const option = make('option', '', label);
    option.value = value;
    option.dataset.category = categoryId;
    parent.append(option);
  };
  if (!movingCategory) addOption(select, '', '各スライドのカテゴリ直下');
  for (const item of categories) {
    const group = make('optgroup');
    group.label = item.name;
    addOption(group, `category:${item.id}`, `${item.name} / カテゴリ直下`, item.id);
    const allowed = data.folders.filter(folder => folder.category === item.id && !movingFolders.some(id => within(folder.id, id)));
    for (const folder of allowed.sort((a, b) => a.path.localeCompare(b.path, 'ja'))) {
      addOption(group, folder.id, `${item.name} / ${folder.path}`, item.id);
    }
    if (group.childElementCount) select.append(group);
  }
  select.selectedIndex = [...select.options].findIndex(option => option.value === preferred);
  if (select.selectedIndex < 0 && select.options.length === 1) select.selectedIndex = 0;
  updateMoveChoice();
}
function updateMoveChoice() {
  const select = $('move-target');
  const option = select.selectedOptions[0];
  const categoryId = option?.dataset.category;
  const crossesCategory = categoryId && data.lectures.some(item => moving.includes(item.name) && item.category !== categoryId);
  $('move-submit').disabled = busy || !option;
  $('move-choice').textContent = option
    ? `移動先　${option.textContent}${crossesCategory ? '（講義のカテゴリも変更します）' : ''}`
    : select.options.length ? '一覧から移動先を選んでください。' : '一致するフォルダーがありません。';
}
function openMove(names, ids = []) {
  if (busy) return;
  moving = names; movingFolders = ids;
  const lectures = data.lectures.filter(item => names.includes(item.name));
  const folders = data.folders.filter(item => ids.includes(item.id));
  const categories = new Set([...lectures, ...folders].map(item => item.category));
  movingCategory = categories.size === 1 ? [...categories][0] : null;
  if (ids.length && !movingCategory) { showError('フォルダーは同じカテゴリ内で移動してください。'); return; }
  const count = names.length + ids.length;
  $('move-summary').textContent = `${count}件を移動します。`;
  $('move-search').value = '';
  let preferred = null;
  if (count === 1) preferred = ids.length ? folders[0].parentId : lectures[0].folderId;
  renderMoveTargets(preferred ?? (count === 1 ? `category:${movingCategory}` : null));
  $('move-dialog').querySelector('[data-error]').hidden = true;
  $('move-dialog').showModal();
  $('move-search').focus();
}
function openDelete(items) {
  if(busy||!items.lectures.length&&!items.folders.length)return;
  deleting={lectures:[...new Set(items.lectures)],folders:[...new Set(items.folders)]};
  const folders=data.folders.filter(item=>deleting.folders.some(id=>within(item.id,id))), names=new Set(deleting.lectures);
  for(const lecture of data.lectures)if(lecture.folderId&&folders.some(folder=>folder.id===lecture.folderId))names.add(lecture.name);
  const parts=[];if(names.size)parts.push(`${names.size}件のスライド`);if(folders.length)parts.push(`${folders.length}個のフォルダー`);
  $('delete-summary').textContent=`${parts.join('と')}をごみ箱に移動します。`;$('delete-items').replaceChildren();
  const titles=[...data.folders.filter(item=>deleting.folders.includes(item.id)).map(item=>`フォルダー：${item.name}`),...data.lectures.filter(item=>deleting.lectures.includes(item.name)).map(item=>item.title)];
  for(const title of titles.slice(0,6))$('delete-items').append(make('li','',title));
  if(titles.length>6)$('delete-items').append(make('li','',`ほか${titles.length-6}件`));
  $('delete-dialog').querySelector('[data-error]').hidden=true;$('delete-dialog').showModal();
}
const batchTitle=batch=>batch.folders.length?batch.folders[0].name:batch.lectures[0]?.title??'削除した項目';
function filteredTrash(){
  const query=$('search').value.trim().normalize('NFKC').toLocaleLowerCase('ja');
  return [...(data.trash??[])].filter(batch=>!query||[...batch.lectures.map(item=>item.title),...batch.folders.map(item=>item.name)].join(' ').normalize('NFKC').toLocaleLowerCase('ja').includes(query)).sort((a,b)=>$('sort').value==='title'?batchTitle(a).localeCompare(batchTitle(b),'ja'):Date.parse(b.deletedAt)-Date.parse(a.deletedAt));
}
function renderTrash(){
  const list=filteredTrash();$('lecture-list').replaceChildren();
  for(const batch of list){
    const tr=make('tr');tr.dataset.trash=batch.id;
    const checkCell=make('td','check-cell'),check=make('input');check.type='checkbox';check.checked=selectedTrash.has(batch.id);check.setAttribute('aria-label',`${batchTitle(batch)}を復元対象に選択`);
    check.addEventListener('change',()=>{if(check.checked)selectedTrash.add(batch.id);else selectedTrash.delete(batch.id);renderSelection();});checkCell.append(check);
    const title=make('td','lecture-title-cell');title.append(make('span','lecture-title-link',batchTitle(batch)),make('div','lecture-description',[...batch.folders.map(item=>item.name),...batch.lectures.map(item=>item.title)].join('、')));
    const categories=[...new Set([...batch.folders,...batch.lectures].map(item=>categoryInfo(item.category)?.name??'カテゴリ未設定'))];
    const place=make('td','location-cell',categories.join('・')),contents=make('td','pages-column',`スライド ${batch.lectureCount}件 / フォルダー ${batch.folderCount}個`),date=make('td','date-column',new Date(batch.deletedAt).toLocaleDateString('ja-JP'));
    const actions=make('td'),restore=make('button','restore-button','復元する');restore.addEventListener('click',()=>restoreItems([batch.id]));
    const purge=make('button','danger-text','完全に削除');purge.setAttribute('aria-label',`${batchTitle(batch)}を完全に削除`);purge.addEventListener('click',()=>openPurge([batch.id]));actions.append(restore,purge);
    tr.append(checkCell,title,place,contents,date,actions);$('lecture-list').append(tr);
  }
  const searching = !!$('search').value.trim();
  $('empty-title').textContent = searching ? 'ごみ箱に該当する項目がありません' : 'ごみ箱は空です';
  $('empty-description').textContent = searching ? '検索語を変更してください。' : '削除したスライド・フォルダーはここから復元できます。';
  $('result-count').textContent=`${list.length}件`;$('empty-state').hidden=!!list.length;renderSelection(list, []);
  $('empty-trash').hidden=!(data.trash??[]).length;
}
// ごみ箱から完全に削除（元に戻せない）。確認の画面で対象を示してから実行する。
let purging=[];
function openPurge(ids){
  if(busy||!ids.length)return;purging=ids;
  const batches=(data.trash??[]).filter(batch=>ids.includes(batch.id));
  const lectures=batches.reduce((sum,batch)=>sum+batch.lectureCount,0),folders=batches.reduce((sum,batch)=>sum+batch.folderCount,0);
  $('purge-summary').textContent=`スライド ${lectures}件・フォルダー ${folders}個を完全に削除します。`;
  $('purge-items').replaceChildren(...batches.slice(0,8).map(batch=>make('li','',batchTitle(batch))),...(batches.length>8?[make('li','',`ほか${batches.length-8}件`)]:[]));
  const dialog=$('purge-dialog');dialog.querySelector('[data-error]').hidden=true;dialog.showModal();
}
async function purgeItems(){
  if(busy||!purging.length)return;
  const result=await change({op:'purge',ids:purging},$('purge-dialog'));if(!result)return;
  $('purge-dialog').close();purging=[];selectedTrash.clear();render();$('library-status').textContent='ごみ箱の項目を完全に削除しました。';
}
async function restoreItems(ids){
  if(busy||!ids.length)return;
  if(!await change({op:'restore',ids}))return;
  clearSelection();render();$('library-status').textContent='スライド・フォルダーを復元しました。';
}
function clearDrag(){dragging=null;document.body.classList.remove('dragging-items');document.querySelectorAll('.drop-target,.drop-blocked,.drag-source').forEach(el=>el.classList.remove('drop-target','drop-blocked','drag-source'));}
function attachDrag(element,items){
  element.draggable=true;element.title=element.title||'ドラッグでフォルダーへ移動できます';
  element.addEventListener('dragstart',event=>{
    if(busy||category==='trash'||event.target.closest('input,select')||event.target.closest('button')&&event.target.closest('button')!==element){event.preventDefault();return;}
    const included=items.lectures.some(name=>selected.has(name))||items.folders.some(id=>selectedFolders.has(id));
    const payload=included?{lectures:[...selected],folders:[...selectedFolders]}:{lectures:[...items.lectures],folders:[...items.folders]};
    const cats=new Set([...data.lectures.filter(item=>payload.lectures.includes(item.name)),...data.folders.filter(item=>payload.folders.includes(item.id))].map(item=>item.category));
    if(!cats.size){event.preventDefault();return;}
    // 共有で受け取った講義だけを運ぶときは、送り主のカテゴリに関係なく自分のカテゴリ・フォルダーへ移せる（「整理」と同じ）。
    const fromInbox=!payload.folders.length&&payload.lectures.length>0&&payload.lectures.every(name=>data.lectures.find(item=>item.name===name)?.share?.inbox);
    dragging={...payload,fromInbox,category:cats.size===1?[...cats][0]:null};event.dataTransfer.clearData();event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('application/x-sakusura-library',JSON.stringify(dragging));event.dataTransfer.setData('text/plain',`${payload.lectures.length+payload.folders.length}件の項目`);
    element.classList.add('drag-source');document.body.classList.add('dragging-items');event.stopPropagation();
  });
  element.addEventListener('dragend',clearDrag);
}
function validDrop(target){return dragging&&!busy&&(target.trash||dragging.fromInbox&&target.category&&target.category!=='other'||target.category===dragging.category&&!dragging.folders.some(id=>target.folderId&&within(target.folderId,id)));}
function attachDrop(element,targetOf){
  element.dataset.dropZone='true';
  element.addEventListener('dragover',event=>{
    if(!dragging)return;event.stopPropagation();const valid=validDrop(targetOf());
    element.classList.toggle('drop-target',!!valid);element.classList.toggle('drop-blocked',!valid);
    if(valid){event.preventDefault();event.dataTransfer.dropEffect='move';}else event.dataTransfer.dropEffect='none';
  });
  element.addEventListener('dragleave',event=>{if(!element.contains(event.relatedTarget)){element.classList.remove('drop-target','drop-blocked');}});
  element.addEventListener('drop',async event=>{
    if(!dragging)return;event.preventDefault();event.stopPropagation();
    const target=targetOf(),valid=validDrop(target),payload=dragging;clearDrag();if(!valid)return;
    if(target.trash){openDelete(payload);return;}
    const body=payload.fromInbox?{op:'assign',lectures:payload.lectures,category:target.category,folderId:target.folderId}:{op:'move',lectures:payload.lectures,folders:payload.folders,category:target.category,folderId:target.folderId};
    const destination = `${categoryInfo(target.category).name} / ${getFolder(target.folderId)?.path ?? 'カテゴリ直下'}`;
    await performMove(body, destination);
  });
}
if (new URLSearchParams(location.search).get('view') === 'reports') {
  $('show-reports').setAttribute('aria-current', 'page');
  $('show-slides').removeAttribute('aria-current');
  for (const id of ['slide-actions', 'slide-section', 'slide-summary', 'slide-folders', 'toggle-slide-folders']) $(id).hidden = true;
  $('report-actions').hidden = $('report-section').hidden = false;
  document.title = 'レポートライブラリ | SAKUSURA';
  try {
    const saved = JSON.parse(sessionStorage.getItem(SLIDE_VIEW_KEY));
    if (saved) {
      const url = new URL('/library?from=reports', location.origin);
      if (saved.lecture) url.searchParams.set('lecture', saved.lecture);
      $('show-slides').href = url;
    }
  } catch {}
  const { setupReports } = await import('./library-reports.js');
  await setupReports({ request, showError });
} else {
  try {
    const stored = localStorage.getItem(FOLDER_PANEL_KEY);
    if (stored === 'open' || stored === 'closed') folderPanelPreference = stored === 'open';
  } catch {}
  setFolderPanel();
  narrowLayout.addEventListener('change', setFolderPanel);
  $('toggle-slide-folders').addEventListener('click', () => {
    folderPanelPreference = $('slide-folders').hidden;
    try { localStorage.setItem(FOLDER_PANEL_KEY, folderPanelPreference ? 'open' : 'closed'); } catch {}
    setFolderPanel();
  });
  $('library-up').addEventListener('click', () => {
    if ($('search').value.trim()) navigate(category, folderId);
    else if (folderId) navigate(category, currentFolder()?.parentId ?? null);
    else navigate();
  });
  const setListScope = value => {
    if (!data || value === includeDescendants) return;
    includeDescendants = value;
    clearSelection();
    renderTree();
    goToPage(1);
  };
  $('scope-direct').addEventListener('click', () => setListScope(false));
  $('scope-descendants').addEventListener('click', () => setListScope(true));
  $('show-reports').addEventListener('click', () => {
    if (!data) return;
    saveHistory();
    try { sessionStorage.setItem(SLIDE_VIEW_KEY, JSON.stringify({ lecture: openedLecture, view: viewState() })); } catch {}
  });
  document.addEventListener('dragend',clearDrag);
  document.addEventListener('keydown',event=>{if(event.key==='Delete'&&category!=='trash'&&!event.target.matches('input,textarea,select')&&!document.querySelector('dialog[open]')){event.preventDefault();openDelete({lectures:[...selected],folders:[...selectedFolders]});}});
  $('new-folder').addEventListener('click',()=>openFolderDialog());$('rename-folder').addEventListener('click',()=>openFolderDialog(true));
  $('delete-folder').addEventListener('click',()=>{if(currentFolder())openDelete({lectures:[],folders:[folderId]});});
  $('delete-selected').addEventListener('click',()=>openDelete({lectures:[...selected],folders:[...selectedFolders]}));
  $('delete-submit').addEventListener('click',async()=>{
    if(!deleting||busy)return;
    const result=await change({op:'trash',...deleting});if(!result)return;
    $('delete-dialog').close();clearSelection();
    if(folderId&&!getFolder(folderId))navigate(category,null);else render();
    $('library-status').textContent='選択した項目をごみ箱に移動しました。';deleting=null;
  });
  $('folder-category').addEventListener('change',()=>fillParents($('folder-category').value));
  $('folder-form').addEventListener('submit',async event=>{
    event.preventDefault(); if (busy) return;
    const name=$('folder-name').value, nextCategory=$('folder-category').value, parent=$('folder-parent').value||null;
    const result=await change(folderMode==='rename'?{op:'rename',id:renameId,name}:{op:'create',name,category:nextCategory,parentId:parent});
    if (!result) return;
    $('folder-dialog').close();
    if (folderMode==='create') navigate(nextCategory,parent); else render();
    $('library-status').textContent=folderMode==='create'?`「${name.trim()}」を作成しました。`:'フォルダー名を変更しました。';
  });
  $('move-search').addEventListener('input', () => renderMoveTargets($('move-target').selectedOptions[0]?.value));
  $('move-search').addEventListener('keydown', event => {
    if (event.isComposing || !['Enter', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    if ($('move-target').options.length) $('move-target').focus();
  });
  $('move-target').addEventListener('change', updateMoveChoice);
  $('move-form').addEventListener('submit', async event => {
    event.preventDefault();
    const option = $('move-target').selectedOptions[0];
    if (busy || !option) return;
    const targetCategory = option.dataset.category;
    const target = option.value.startsWith('category:') ? null : option.value || null;
    const body = movingFolders.length
      ? { op: 'move', lectures: moving, folders: movingFolders, category: movingCategory, folderId: target }
      : { op: 'assign', lectures: moving, folderId: target, ...(targetCategory && targetCategory !== 'other' && { category: targetCategory }) };
    await performMove(body, option.textContent);
  });
  $('undo-move').addEventListener('click', async () => {
    if (!undoMoveToken || busy) return;
    if (!await change({ op: 'undo-move', token: undoMoveToken })) return;
    revealFolderPath();
    render();
    $('library-status').textContent = '移動を元に戻しました。';
  });
  for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click',()=>{if(!busy)$(button.dataset.close).close();});
  for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  function updateSearch() {
    if (!data) return;
    page = 1; clearSelection(); renderTree(); renderBreadcrumbs(); renderLectures(); saveHistory();
  }
  $('search').addEventListener('input', updateSearch);
  $('search-scope').addEventListener('change', event => { searchScope = event.target.value; updateSearch(); });
  $('search-everywhere').addEventListener('click', () => {
    searchScope = 'all'; renderSearchScope(); $('search-scope').focus(); updateSearch();
  });
  $('folder-list-toggle').addEventListener('click', event => {
    foldersOpen = event.currentTarget.getAttribute('aria-expanded') !== 'true';
    renderFolders(visibleFolders(), filteredLectures().length);
    renderSelection(); saveHistory();
  });
  $('sort').addEventListener('change', () => { if (data) goToPage(1); });
  $('refresh').addEventListener('click',async()=>{setBusy(true);showError();try{await refresh();$('library-status').textContent='一覧を更新しました。';}catch(error){showError(error.message);}finally{setBusy(false);}});
  $('select-all').addEventListener('change',event=>{
    if(category==='trash'){for(const item of filteredTrash()){if(event.target.checked)selectedTrash.add(item.id);else selectedTrash.delete(item.id);}}
    else{for(const item of pageItems().lectures){if(event.target.checked)selected.add(item.name);else selected.delete(item.name);}}
    renderLectures();
  });
  $('select-all-folders').addEventListener('change', event => {
    const folders = visibleFolders();
    for (const item of folders) {
      if (event.target.checked) selectedFolders.add(item.id);
      else selectedFolders.delete(item.id);
    }
    renderTree();renderLectures();
  });
  $('clear-selection').addEventListener('click',()=>{clearSelection();renderTree();renderLectures();});$('move-selected').addEventListener('click',()=>openMove([...selected],[...selectedFolders]));
  $('restore-selected').addEventListener('click',()=>restoreItems([...selectedTrash]));
  $('purge-selected').addEventListener('click',()=>openPurge([...selectedTrash]));
  $('empty-trash').addEventListener('click',()=>openPurge((data.trash??[]).map(batch=>batch.id)));
  $('purge-submit').addEventListener('click',purgeItems);
  window.addEventListener('popstate', () => { if (data) { showError(); $('library-status').textContent = ''; restoreView(); } });
  window.addEventListener('pagehide', saveHistory);
  main.addEventListener('scrollend', saveHistory);
  window.addEventListener('storage',event=>{if(event.key==='sakusura-ui-settings'){applyDensity();return;}if(event.key==='sakusura-library-updated'&&!busy&&!dragging&&!document.querySelector('dialog[open]'))void refresh().catch(error=>showError(error.message));});
  $('sort').value=readSettings().librarySort;applyDensity();
  setupShare({
    importButton: $('share-import'), fileInput: $('share-file'), refresh, showError,
    status: (text, isError = false) => { if (isError) showError(text); else $('library-status').textContent = text; },
    onLectureImported: () => navigate('inbox'),
  });
  try {
    data = await request('/api/library');
    restoreView();
  } catch(error){showError(error.message);}
}
