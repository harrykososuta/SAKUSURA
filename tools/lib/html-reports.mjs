import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT } from './project.mjs';

const MAX_BYTES = 20 * 1024 * 1024;
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const FILE_NAME = /^[^\\/\u0000-\u001f\u007f]{1,200}\.html?$/i;
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

export const HTML_REPORT_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

export async function readHtmlReportUpload(request) {
  const message = 'HTMLレポートは20MB以内のファイルを選んでください。';
  if (Number(request.headers['content-length']) > MAX_BYTES) { request.resume(); fail(413, message); }
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BYTES) fail(413, message);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function readTitle(html, name) {
  const head = html.slice(0, 64 * 1024).split(/<\/head\s*>|<body\b/i, 1)[0];
  const title = head.match(/<title\b[^>]*>([^]*?)<\/title\s*>/i)?.[1] ?? '';
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
  return title.replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, entity) => entities[entity])
    .replace(/\s+/g, ' ').trim().slice(0, 200) || name.replace(/\.html?$/i, '');
}

export function createHtmlReportStore({ directory = join(ROOT, 'library', 'html-reports') } = {}) {
  async function list() {
    const files = await readdir(directory, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const entries = files.filter(file => file.isFile() && file.name.endsWith('.json') && ID.test(file.name.slice(0, -5)));
    const reports = await Promise.all(entries.map(async file => {
      try { return JSON.parse(await readFile(join(directory, file.name), 'utf8')); }
      catch (error) {
        if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
        throw error;
      }
    }));
    return reports.filter(item => ID.test(item?.id) && typeof item.title === 'string' && FILE_NAME.test(item.fileName) && Number.isFinite(Date.parse(item.importedAt)))
      .map(item => ({ ...item, folderId: ID.test(item.folderId ?? '') ? item.folderId : null }));
  }

  // フォルダー（1階層）は folders.json に、各レポートの所属は <id>.json の folderId に持つ。
  const foldersFile = join(directory, 'folders.json');
  async function readFolders() {
    let value;
    try { value = JSON.parse(await readFile(foldersFile, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return [];
      throw error;
    }
    return (Array.isArray(value?.folders) ? value.folders : [])
      .filter(item => ID.test(item?.id) && typeof item.name === 'string' && item.name.trim());
  }
  async function writeJson(path, value) {
    await mkdir(directory, { recursive: true });
    const staged = `${path}.${randomUUID()}.tmp`;
    await writeFile(staged, JSON.stringify(value, null, 2) + '\n');
    try { await rename(staged, path); }
    catch (error) { await unlink(staged).catch(() => {}); throw error; }
  }
  async function snapshot() {
    const [reports, folders] = await Promise.all([list(), readFolders()]);
    const known = new Set(folders.map(folder => folder.id));
    return { folders, reports: reports.map(item => known.has(item.folderId) ? item : { ...item, folderId: null }) };
  }

  const folderName = (value, folders, exceptId) => {
    const name = typeof value === 'string' ? value.normalize('NFKC').replace(/\s+/g, ' ').trim() : '';
    if (!name || name.length > 60) fail(422, 'フォルダー名は1〜60文字で入力してください。');
    const key = name.toLocaleLowerCase('ja');
    if (folders.some(folder => folder.id !== exceptId && folder.name.toLocaleLowerCase('ja') === key)) fail(409, `「${name}」というフォルダーはすでにあります。`);
    return name;
  };
  async function setFolder(ids, folderId) {
    for (const id of ids) {
      const path = join(directory, `${id}.json`);
      let item;
      try { item = JSON.parse(await readFile(path, 'utf8')); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      if ((item.folderId ?? null) === folderId) continue;
      if (folderId) item.folderId = folderId; else delete item.folderId;
      await writeJson(path, item);
    }
  }
  const reportPath = id => ID.test(id ?? '') ? join(directory, `${id}.json`) : fail(404, 'レポートが見つかりません。一覧を更新してください。');
  async function readReport(path) {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') fail(404, 'レポートが見つかりません。一覧を更新してください。'); throw error; }
  }
  let queue = Promise.resolve();
  function organize(body) {
    const task = queue.then(async () => {
      const folders = await readFolders();
      const target = id => folders.find(folder => folder.id === id) ?? fail(404, 'フォルダーが見つかりません。一覧を更新してください。');
      let created = null;
      if (body?.op === 'create-folder') {
        created = { id: randomUUID(), name: folderName(body.name, folders), createdAt: new Date().toISOString() };
        await writeJson(foldersFile, { folders: [...folders, created] });
      } else if (body?.op === 'rename-folder') {
        const folder = target(body.id);
        folder.name = folderName(body.name, folders, folder.id);
        await writeJson(foldersFile, { folders });
      } else if (body?.op === 'delete-folder') {
        const folder = target(body.id);
        const reports = await list();
        await setFolder(reports.filter(item => item.folderId === folder.id).map(item => item.id), null);
        await writeJson(foldersFile, { folders: folders.filter(item => item.id !== folder.id) });
      } else if (body?.op === 'move') {
        const ids = Array.isArray(body.ids) ? [...new Set(body.ids)] : [];
        if (!ids.length || ids.length > 500 || !ids.every(id => ID.test(id ?? ''))) fail(422, '移動するレポートを選んでください。');
        const folderId = body.folderId == null ? null : target(body.folderId).id;
        await setFolder(ids, folderId);
      } else if (body?.op === 'rename-report') {
        const path = reportPath(body.id);
        const item = await readReport(path);
        const title = typeof body.title === 'string' ? body.title.normalize('NFKC').replace(/\s+/g, ' ').trim() : '';
        if (!title || title.length > 200) fail(422, 'レポート名は1〜200文字で入力してください。');
        item.title = title;
        await writeJson(path, item);
      } else if (body?.op === 'delete-report') {
        // 完全には消さず trash/ へ移す（必要ならエクスプローラーから戻せる）。
        const path = reportPath(body.id);
        await readReport(path);
        const trash = join(directory, 'trash');
        await mkdir(trash, { recursive: true });
        await rename(join(directory, `${body.id}.html`), join(trash, `${body.id}.html`)).catch(error => { if (error.code !== 'ENOENT') throw error; });
        await rename(path, join(trash, `${body.id}.json`));
      } else fail(400, '対応していない操作です。');
      return { ...await snapshot(), ...(created ? { created } : {}) };
    });
    queue = task.catch(() => {});
    return task;
  }

  async function add(buffer, fileName, folderId = null) {
    if (!FILE_NAME.test(fileName ?? '')) fail(422, '拡張子が .html または .htm のファイルを選んでください。');
    if (buffer.length > MAX_BYTES) fail(413, 'HTMLレポートは20MB以内のファイルを選んでください。');
    let html;
    try { html = new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
    catch { fail(422, 'HTMLファイルをUTF-8で保存してから取り込んでください。'); }
    if (!/<(?:!doctype\s+html\b|!--|[a-z][\w:-]*(?=[\s/>]))/i.test(html) || html.includes('\0')) fail(422, 'HTMLの内容を確認してください。');

    const id = randomUUID();
    const folder = folderId && (await readFolders()).find(entry => entry.id === folderId);
    const item = { id, title: readTitle(html, fileName), fileName, importedAt: new Date().toISOString(), ...(folder ? { folderId: folder.id } : {}) };
    await mkdir(directory, { recursive: true });
    const document = join(directory, `${id}.html`);
    const staged = join(directory, `${id}.tmp`);
    await writeFile(staged, JSON.stringify(item) + '\n', { flag: 'wx' });
    try {
      await writeFile(document, buffer, { flag: 'wx' });
      await rename(staged, join(directory, `${id}.json`));
    } catch (error) {
      const cleanup = [unlink(staged)];
      if (error.code !== 'EEXIST') cleanup.push(unlink(document));
      await Promise.allSettled(cleanup);
      throw error;
    }
    return item;
  }

  async function read(id) {
    if (!ID.test(id ?? '')) fail(404, 'HTMLレポートが見つかりません。');
    try {
      await readFile(join(directory, `${id}.json`));
      return await readFile(join(directory, `${id}.html`));
    } catch (error) {
      if (error.code === 'ENOENT') fail(404, 'HTMLレポートが見つかりません。');
      throw error;
    }
  }
  return { list, snapshot, organize, add, read };
}
