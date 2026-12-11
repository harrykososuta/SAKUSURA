// ライブラリの「共有で受け取った」講義のドラッグ移動と、ごみ箱の完全削除を、一時フォルダーの分類情報と差し替えた削除処理で確かめる。
// 実講義のファイル・分類（library/index.json）・share.json には触れない。使い方: node tools/library-trash-qa.mjs
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { createStudioServer } from './server.mjs';
import { createLibraryStore, libraryCategories } from './lib/library-store.mjs';
import { createHtmlReportStore } from './lib/html-reports.mjs';
import { launchBrowser, until } from './lib/browser.mjs';

const directory = await mkdtemp(join(tmpdir(), 'sakusura-library-trash-qa-'));
const removed = [], categoryChanges = [], leftInbox = [];
let server, session;
try {
  // カテゴリは実設定（designs/category-presets.json）に依存させない。配布版はカテゴリなしで始まるため、確認用のカテゴリを使う。
  const mine = 'qa-mine';
  const getCategories = async () => [{ id: mine, name: '確認用カテゴリ', color: '#2f5d8a' }, ...(await libraryCategories()).filter(item => item.id === 'other')];
  let lectures = [
    { name: 'zz-inbox-received', title: '受け取った講義', category: 'other', slides: 3, updatedAt: 3000, share: { id: 'x', revision: 1, author: '送り主', importedAt: new Date().toISOString(), inbox: true } },
    { name: 'zz-mine-a', title: '自分の講義A', category: mine, slides: 12, updatedAt: 2000 },
    { name: 'zz-mine-b', title: '自分の講義B', category: mine, slides: 12, updatedAt: 1000 },
  ];
  const store = createLibraryStore({ directory, getCategories, getLectures: async () => structuredClone(lectures),
    setCategory: async (name, category) => { categoryChanges.push([name, category]); lectures = lectures.map(item => item.name === name ? { ...item, category } : item); },
    leaveInbox: async name => { leftInbox.push(name); lectures = lectures.map(item => item.name === name ? { ...item, share: { ...item.share, inbox: false } } : item); },
    removeLecture: async name => { removed.push(name); lectures = lectures.filter(item => item.name !== name); } });
  let view = await store.snapshot();
  view = await store.change({ revision: view.revision, op: 'create', name: '整理先', category: mine });
  const folderId = view.createdId;
  server = await createStudioServer({ port: 0, libraryStore: store, reportStore: createHtmlReportStore({ directory: join(directory, 'html-reports') }) });
  const base = `http://127.0.0.1:${server.address().port}`;
  session = await launchBrowser(); const { cdp } = session;
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false }, session.sessionId);
  const open = async path => { await cdp.send('Page.navigate', { url: base + path }, session.sessionId); await until(() => cdp.evaluate("!!document.querySelector('#lecture-list tr') || document.getElementById('empty-state')?.hidden === false"), '画面を読み込めません'); };

  // 1. 受け取り箱の講義を、自分のカテゴリのフォルダーへドラッグする（カテゴリが違っても移せる）。
  await open('/library?view=inbox');
  await cdp.evaluate(`document.querySelector('.tree-button[data-category="${mine}"]').closest('.tree-row').querySelector('.tree-toggle').click()`);
  const dropped = await cdp.evaluate(`(async () => {
    const row = document.querySelector('#lecture-list tr');
    const target = document.querySelector('.tree-button[data-folder="${folderId}"]');
    if (!row || !target?.offsetParent) return 'missing:' + !!row + ':' + !!target?.offsetParent;
    const dt = new DataTransfer(); const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
    fire(row, 'dragstart'); const over = !fire(target, 'dragover'); const blocked = target.classList.contains('drop-blocked'); fire(target, 'drop');
    return JSON.stringify({ over, blocked });
  })()`);
  assert.deepEqual(JSON.parse(dropped), { over: true, blocked: false }, `受け取った講義をフォルダーへドロップできません: ${dropped}`);
  await until(() => cdp.evaluate("!document.getElementById('move-notice').hidden&&document.getElementById('move-status').textContent.includes('移動しました')"), 'ドラッグ後に移動されません');
  assert.equal(await cdp.evaluate("document.getElementById('undo-move').hidden"), true);
  view = await store.snapshot();
  const received = view.lectures.find(item => item.name === 'zz-inbox-received');
  assert.equal(received.folderId, folderId); assert.deepEqual(categoryChanges, [['zz-inbox-received', mine]]); assert.deepEqual(leftInbox, ['zz-inbox-received']);
  console.log('PASS: 受け取った講義をドラッグで自分のフォルダーへ移動（カテゴリも移る・受け取り箱から外れる）');

  // 2. ごみ箱：1件ずつの「完全に削除」と「ごみ箱を空にする」。
  view = await store.change({ revision: view.revision, op: 'trash', lectures: ['zz-mine-a'] });
  view = await store.change({ revision: view.revision, op: 'trash', lectures: ['zz-mine-b'] });
  await open('/library?view=trash');
  assert.equal(await cdp.evaluate("document.getElementById('empty-trash').hidden"), false, '「ごみ箱を空にする」が表示されません');
  await cdp.evaluate("[...document.querySelectorAll('#lecture-list button')].find(b => b.textContent === '完全に削除' && b.closest('tr').textContent.includes('自分の講義A')).click()");
  await until(() => cdp.evaluate("document.getElementById('purge-dialog').open"), '確認の画面が開きません');
  assert.match(await cdp.evaluate("document.getElementById('purge-summary').textContent"), /スライド 1件/);
  assert.deepEqual(removed, [], '確認前に削除されました');
  await cdp.evaluate("document.getElementById('purge-submit').click()");
  await until(() => cdp.evaluate("!document.getElementById('purge-dialog').open && document.getElementById('library-status').textContent.includes('完全に削除')"), '完全削除が終わりません');
  assert.deepEqual(removed, ['zz-mine-a']);
  console.log('PASS: ごみ箱の1件を確認つきで完全に削除');
  await cdp.evaluate("document.getElementById('empty-trash').click()");
  await until(() => cdp.evaluate("document.getElementById('purge-dialog').open"), '確認の画面が開きません');
  await cdp.evaluate("document.querySelector('#purge-dialog [data-close]').click()");
  assert.deepEqual(removed, ['zz-mine-a'], 'キャンセルしたのに削除されました');
  await cdp.evaluate("document.getElementById('empty-trash').click()");
  await until(() => cdp.evaluate("document.getElementById('purge-dialog').open"), '確認の画面が開きません');
  await cdp.evaluate("document.getElementById('purge-submit').click()");
  await until(() => cdp.evaluate("!document.getElementById('empty-state').hidden && document.getElementById('empty-trash').hidden"), 'ごみ箱が空になりません');
  assert.deepEqual(removed, ['zz-mine-a', 'zz-mine-b']);
  console.log('PASS: キャンセルでは消さず、「ごみ箱を空にする」で残りを完全に削除');
  const errors = cdp.events.filter(event => event.method === 'Runtime.exceptionThrown');
  assert.equal(errors.length, 0, JSON.stringify(errors));
  console.log('Library trash QA PASS');
} catch (error) { console.error(error.stack ?? error.message); process.exitCode = 1; }
finally {
  if (session) await session.close();
  if (server) await new Promise(done => server.close(done));
  assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep)); await rm(directory, { recursive: true, force: true });
}
