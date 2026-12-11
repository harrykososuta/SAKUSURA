import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { emptyReviews, validateReviews, reviewSummary, reviewStrokePath } from '../src/reviews.js';
import { readLectureReviews, saveLectureReviews } from '../tools/lib/review-store.mjs';
import { createShareStore } from '../tools/lib/share.mjs';
import { createDesignStore } from '../tools/lib/design-store.mjs';
import { writeZip } from '../tools/lib/write-zip.mjs';
import { createStudioServer } from '../tools/server.mjs';

const sampleLecture = () => ({
  version: 1,
  title: '添削テスト講義',
  number: '1',
  category: 'ai',
  design: 'sakusura-standard',
  rules: 'free',
  targetSeconds: 60,
  slides: [
    {
      id: 'slide-01',
      layout: 'title',
      title: '添削テスト講義',
      blocks: [{ id: 'b1', text: '本文' }],
      cues: [{ at: 0, target: 'b1' }],
      narration: 'テスト原稿です。',
      plannedSeconds: 10,
      gapAfter: 0.5,
    },
  ],
});

const sampleReviews = () => ({
  version: 1,
  pins: [
    {
      id: 'pin-001',
      slideId: 'slide-01',
      x: 960,
      y: 540,
      author: '山田 花子',
      text: 'ここの表現をもう少し簡潔にしてください',
      createdAt: '2026-12-07T07:00:00.000Z',
      resolved: false,
      resolvedAt: null,
      resolvedBy: null,
      replies: [
        {
          id: 'rep-001',
          author: '佐藤 太郎',
          text: '修正します',
          createdAt: '2026-12-07T07:05:00.000Z',
        },
      ],
    },
  ],
  strokes: [
    {
      id: 'str-001',
      slideId: 'slide-01',
      author: '山田 花子',
      color: '#e5252a',
      width: 7,
      points: [[200, 300], [320, 340], [420, 310]],
      createdAt: '2026-12-07T07:01:00.000Z',
    },
  ],
});

test('validateReviews は正常な添削を通し、不正な座標・色・空本文を拒否する', () => {
  assert.deepEqual(validateReviews(emptyReviews()), []);
  assert.deepEqual(validateReviews(sampleReviews()), []);
  assert.equal(reviewStrokePath([[10, 20], [30, 40]]), 'M10 20L30 40');
  assert.deepEqual(reviewSummary(sampleReviews()), {
    totalPins: 1, openPins: 1, resolvedPins: 0, strokes: 1, hasAny: true,
  });

  const badCoord = sampleReviews();
  badCoord.pins[0].x = 2500;
  assert.ok(validateReviews(badCoord).length > 0);

  const badText = sampleReviews();
  badText.pins[0].text = '   ';
  assert.ok(validateReviews(badText).length > 0);

  const badColor = sampleReviews();
  badColor.strokes[0].color = 'red';
  assert.ok(validateReviews(badColor).length > 0);

  const badPoint = sampleReviews();
  badPoint.strokes[0].points.push([-10, 50]);
  assert.ok(validateReviews(badPoint).length > 0);
});

test('review-store は保存・版衝突(409)・全消去時のファイル削除を正しく扱う', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sakusura-review-store-'));
  try {
    const dir = join(root, 'lectures', 'sample-review');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'lecture.json'), JSON.stringify(sampleLecture(), null, 2));

    const first = await readLectureReviews('sample-review', { root });
    assert.equal(first.revision, 'empty');
    assert.equal(first.reviews.pins.length, 0);

    const saved = await saveLectureReviews('sample-review', sampleReviews(), first.revision, { root });
    assert.equal(saved.status, 200);
    assert.notEqual(saved.revision, 'empty');

    // 古い版では 409 で拒否される
    const conflict = await saveLectureReviews('sample-review', sampleReviews(), 'empty', { root });
    assert.equal(conflict.status, 409);

    // 再読込で同じ内容が得られる
    const reloaded = await readLectureReviews('sample-review', { root });
    assert.equal(reloaded.reviews.pins.length, 1);
    assert.equal(reloaded.reviews.strokes.length, 1);

    // 空に戻すと reviews.json を削除して empty に戻る
    const cleared = await saveLectureReviews('sample-review', emptyReviews(), saved.revision, { root });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.revision, 'empty');
    await assert.rejects(() => stat(join(dir, 'reviews.json')), { code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('共有ZIPは reviews.json を同梱して往復でき、不正な reviews.json は取り込み前に拒否する', async () => {
  const senderRoot = await mkdtemp(join(tmpdir(), 'sakusura-review-sender-'));
  const receiverRoot = await mkdtemp(join(tmpdir(), 'sakusura-review-receiver-'));
  try {
    const slug = 'review-roundtrip';
    const senderDir = join(senderRoot, 'lectures', slug);
    await mkdir(senderDir, { recursive: true });
    await writeFile(join(senderDir, 'lecture.json'), JSON.stringify(sampleLecture(), null, 2));
    await writeFile(join(senderDir, 'reviews.json'), JSON.stringify(sampleReviews(), null, 2));

    const senderStore = createShareStore({
      root: senderRoot,
      designStore: createDesignStore({ directory: join(senderRoot, 'designs'), lecturesDirectory: join(senderRoot, 'lectures') }),
    });
    const receiverStore = createShareStore({
      root: receiverRoot,
      designStore: createDesignStore({ directory: join(receiverRoot, 'designs'), lecturesDirectory: join(receiverRoot, 'lectures') }),
    });

    const exported = await senderStore.exportLecture(slug, { author: '山田 花子', audio: false });
    const zipBuffer = await readFile(exported.path);
    const inspected = await receiverStore.inspect(zipBuffer);
    assert.equal(inspected.reviews?.openPins, 1);
    assert.equal(inspected.reviews?.strokes, 1);

    const imported = await receiverStore.importPackage(zipBuffer);
    assert.equal(imported.slug, slug);
    const received = await readLectureReviews(slug, { root: receiverRoot });
    assert.equal(received.reviews.pins.length, 1);
    assert.equal(received.reviews.pins[0].text, 'ここの表現をもう少し簡潔にしてください');
    assert.equal(received.reviews.strokes.length, 1);
    assert.equal(received.share?.author, '山田 花子');

    // 不正な reviews.json を含むZIPは1ファイルも書かずに拒否する
    const sha256 = buf => createHash('sha256').update(buf).digest('hex');
    const badLectureBuf = Buffer.from(JSON.stringify(sampleLecture()));
    const badReviewBuf = Buffer.from(JSON.stringify({ version: 1, pins: [{ id: 'bad', slideId: 'slide-01', x: 99999, y: 0, text: '', resolved: false }], strokes: [] }));
    const manifest = {
      format: 'sakusura-share',
      formatVersion: 1,
      kind: 'lecture',
      id: 'SKS-2345-6789',
      revision: 1,
      author: 'テスト',
      title: '不正添削テスト',
      exportedAt: '2026-12-07T07:00:00.000Z',
      sakusuraVersion: '1.3.2',
      lecture: { slug: 'bad-review-slug', type: 'json', category: 'ai', audio: false },
      designs: [],
      files: [
        { path: 'lecture/lecture.json', size: badLectureBuf.length, sha256: sha256(badLectureBuf) },
        { path: 'lecture/reviews.json', size: badReviewBuf.length, sha256: sha256(badReviewBuf) },
      ],
    };
    const badZip = writeZip([
      { name: 'share.json', data: Buffer.from(JSON.stringify(manifest)) },
      { name: 'lecture/lecture.json', data: badLectureBuf },
      { name: 'lecture/reviews.json', data: badReviewBuf },
    ]);
    await assert.rejects(() => receiverStore.importPackage(badZip), { status: 422 });
    await assert.rejects(() => stat(join(receiverRoot, 'lectures', 'bad-review-slug')), { code: 'ENOENT' });
  } finally {
    await rm(senderRoot, { recursive: true, force: true });
    await rm(receiverRoot, { recursive: true, force: true });
  }
});

test('/api/lecture/reviews は Origin 制限を守り、添削の取得と保存を行える', async () => {
  const server = await createStudioServer({ port: 0 });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // 別Origin・ヘッダーなし PUT は 403
    const denied = await fetch(`${base}/api/lecture/reviews?name=demo`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reviews: emptyReviews(), revision: 'empty' }),
    });
    assert.equal(denied.status, 403);

    const got = await fetch(`${base}/api/lecture/reviews?name=demo`);
    assert.equal(got.status, 200);
    const body = await got.json();
    assert.equal(body.reviews.version, 1);
    assert.ok(Array.isArray(body.reviews.pins));
    assert.ok(Array.isArray(body.reviews.strokes));
  } finally {
    server.close();
  }
});
