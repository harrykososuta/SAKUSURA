import test from 'node:test';
import assert from 'node:assert/strict';
import { subtitleCues, subtitleAt, validateLecture } from '../src/core.js';

test('字幕：文ごとに分け、発話区間に文字数で割り振る', () => {
  const cues = subtitleCues('まず、穿刺の前に**エコー**で見ます。次に、針を進めます。', 0.5, 10.5);
  assert.deepEqual(cues.map(c => c.text), ['まず、穿刺の前にエコーで見ます', '次に、針を進めます']);
  assert.equal(cues[0].from, 0.5);
  assert.equal(cues.at(-1).to, 10.5);
  assert.ok(cues[0].to > 5, '長い文ほど長く表示する');
  assert.equal(subtitleAt(cues, 0.2), '', '発話前は出さない');
  assert.equal(subtitleAt(cues, 1), 'まず、穿刺の前にエコーで見ます');
  assert.equal(subtitleAt(cues, 10), '次に、針を進めます');
  assert.equal(subtitleAt(cues, 10.6), '', '発話後は消す');
});

test('字幕：長い文は中央に近い読点で分ける', () => {
  const sentence = 'エコー下穿刺では、血管の深さや走行、周りの組織との位置関係を、穿刺の前と穿刺中の両方で、画面で確かめながら針を進めることができます。';
  const cues = subtitleCues(sentence, 0, 20);
  assert.ok(cues.length >= 2);
  assert.ok(cues.every(c => c.text.length <= 40));
  assert.equal(cues.map(c => c.text).join('、'), sentence.replace(/。$/, ''));
});

test('字幕：subtitles は true だけを受け付ける', () => {
  const base = { version: 1, title: 't', targetSeconds: 10, slides: [] };
  assert.ok(!validateLecture({ ...base, subtitles: true }).some(e => e.includes('subtitles')));
  assert.ok(validateLecture({ ...base, subtitles: 'yes' }).some(e => e.includes('subtitles')));
});
