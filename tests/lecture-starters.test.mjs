import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STANDARD_DESIGN_ID, standardDesign } from '../src/design-theme.js';
import { validateLecture } from '../src/core.js';
import { createStarterLecture, lectureStarterOptions } from '../tools/lib/lecture-starters.mjs';

const designStore = {
  async get(id) {
    if (id === STANDARD_DESIGN_ID) return { id, design: standardDesign() };
    throw Object.assign(new Error('No saved template'), { code: 'ENOENT' });
  },
};

test('講義を新規作成・見本コピーでき、同じタイトルでも元の内容を上書きしない', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sakusura-starters-test-'));
  const options = { designStore, directory };
  const title = '研修の見本';
  const design = STANDARD_DESIGN_ID;
  try {
    const choices = await lectureStarterOptions(designStore);
    assert.deepEqual(choices.designs.map(item => item.id), [design]);
    assert.deepEqual(await readdir(directory), []);
    await assert.rejects(createStarterLecture({ title, kind: 'blank', design: 'missing' }, options), { status: 400 });
    assert.deepEqual(await readdir(directory), []);
    const [blank, copy] = await Promise.all(['blank', 'example'].map(kind => createStarterLecture({ title, kind, design }, options)));
    assert.notEqual(blank.name, copy.name);
    const read = async name => JSON.parse(await readFile(join(directory, name, 'lecture.json'), 'utf8'));
    const [blankLecture, copiedLecture] = await Promise.all([read(blank.name), read(copy.name)]);
    for (const lecture of [blankLecture, copiedLecture]) {
      assert.deepEqual(validateLecture(lecture), []);
      assert.equal(lecture.title, title);
      assert.equal(lecture.slides[0].title, title);
    }
    assert.equal(blankLecture.slides.length, 1);
    assert.deepEqual(copiedLecture.slides.slice(1), choices.example.slides.slice(1));
    assert.equal(await readFile(join(directory, copy.name, 'theme.css'), 'utf8'), copiedLecture.theme.css);
  } finally {
    for (const name of await readdir(directory)) {
      const root = join(directory, name);
      for (const file of await readdir(root)) await unlink(join(root, file));
      await rmdir(root);
    }
    await rmdir(directory);
  }
});
