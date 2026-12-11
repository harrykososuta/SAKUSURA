// 講義ごとの添削データ（lectures/<slug>/reviews.json）の読み書き。
// lecture.json とは分離して保存し、再生・動画・PDFには影響させない。
// 共有ZIP（tools/lib/share.mjs）には reviews.json が同梱される。
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { ROOT, lectureRoot } from './project.mjs';
import { emptyReviews, validateReviews } from '../../src/reviews.js';

const EMPTY_REVISION = 'empty';
const hashOf = data => createHash('sha256').update(data).digest('hex');
const queues = new Map();

function directoryOf(name, root) {
  const safe = lectureRoot(name);
  if (!root || root === ROOT) return safe;
  return join(root, 'lectures', name);
}

async function readJsonOptional(path) {
  try {
    const raw = await readFile(path);
    return { raw, data: JSON.parse(raw.toString('utf8').replace(/^﻿/, '')) };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function readLectureReviews(name, { root = ROOT } = {}) {
  const dir = directoryOf(name, root);
  const found = await readJsonOptional(join(dir, 'reviews.json'));
  let reviews = emptyReviews(), revision = EMPTY_REVISION;
  if (found) {
    if (validateReviews(found.data).length) {
      throw Object.assign(new Error('reviews.json の形式が正しくありません。'), { status: 422 });
    }
    reviews = found.data;
    revision = hashOf(found.raw);
  }
  let share = null;
  try {
    const foundShare = await readJsonOptional(join(dir, 'share.json'));
    if (foundShare?.data?.id) {
      share = {
        id: foundShare.data.id,
        revision: foundShare.data.revision,
        author: foundShare.data.author ?? '',
        originId: foundShare.data.originId ?? null,
        importedAt: foundShare.data.importedAt ?? null,
        exportedAt: foundShare.data.exportedAt ?? null,
      };
    }
  } catch { /* share.json が読めない場合も添削は使える */ }
  let defaultAuthor = '';
  try {
    const settings = await readJsonOptional(join(root, 'library', 'share-settings.json'));
    if (typeof settings?.data?.author === 'string') defaultAuthor = settings.data.author;
  } catch { /* 未設定でも可 */ }
  return { reviews, revision, share, defaultAuthor };
}

export function saveLectureReviews(name, reviews, revision, { root = ROOT } = {}) {
  const dir = directoryOf(name, root);
  const queueKey = `${root}:${name}`;
  const job = (queues.get(queueKey) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const path = join(dir, 'reviews.json');
    const current = await readFile(path).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    const currentRevision = current ? hashOf(current) : EMPTY_REVISION;
    if (currentRevision !== revision) {
      return { status: 409, error: '別の画面またはファイルで添削が更新されています。再読み込みして確認してください。' };
    }
    let errors;
    try { errors = validateReviews(reviews); }
    catch { return { status: 422, error: '添削データの形式を確認してください。' }; }
    if (errors.length) return { status: 422, error: errors.join('\n') };

    const isEmpty = reviews.pins.length === 0 && reviews.strokes.length === 0;
    if (isEmpty) {
      if (current) await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
      return { status: 200, reviews: emptyReviews(), revision: EMPTY_REVISION };
    }

    const normalized = { version: 1, pins: reviews.pins, strokes: reviews.strokes };
    const text = `${JSON.stringify(normalized, null, 2)}\n`;
    const data = Buffer.from(text, 'utf8');
    if (current && current.equals(data)) {
      return { status: 200, reviews: normalized, revision: currentRevision };
    }
    const temp = join(dir, `.reviews-${randomUUID()}.tmp`);
    try {
      await writeFile(temp, data, { flag: 'wx' });
      const check = await readFile(path).catch(error => (error.code === 'ENOENT' ? null : Promise.reject(error)));
      if ((check ? hashOf(check) : EMPTY_REVISION) !== revision) {
        return { status: 409, error: '保存中に別の変更が見つかりました。再読み込みしてください。' };
      }
      await rename(temp, path);
    } finally {
      await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
    return { status: 200, reviews: normalized, revision: hashOf(data) };
  });
  queues.set(queueKey, job);
  job.finally(() => { if (queues.get(queueKey) === job) queues.delete(queueKey); }).catch(() => {});
  return job;
}
