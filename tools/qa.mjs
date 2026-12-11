import { join } from 'node:path';
import { access } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { ROOT, ensureLectureReports, loadLecture, loadTtsConfig, argumentValue, writeJson } from './lib/project.mjs';
import { audioManifest } from './lib/cache.mjs';
import { imageManifest } from './lib/images.mjs';
import { validateDeckStructure, plainText, DIAGRAM_BLOCKS, isDense } from '../src/core.js';
import { shapeName } from '../src/shapes.js';
import { motionPlan } from '../src/motion.js';

// 読み比べ用：空白・句読点・かっこを除いて比べる。
const spoken = value => plainText(value).replace(/[\s、。，．,.・:：;；!！?？「」『』（）()［］\[\]【】…‥〜~ー―-]/g, '');
// 編集画面で足した図形・文字の確認（エラーにはせず、完成前に人へ確認する項目）。
// unread：足した文字がナレーションで読まれていない / untimed：表示タイミング（cue）が未設定で、最初から表示される。
export function shapeNotices(lecture) {
  const unread = [], untimed = [];
  for (const [index, slide] of lecture.slides.entries()) {
    const narration = spoken(slide.ttsText ?? slide.narration);
    const cued = new Set(slide.cues.map(cue => cue.target));
    for (const shape of slide.shapes ?? []) {
      const item = { page: index + 1, slide: slide.id, id: shape.id, name: shapeName(shape) };
      if (shape.kind === 'text' && !narration.includes(spoken(shape.text))) unread.push({ ...item, text: plainText(shape.text) });
      if (!cued.has(shape.id)) untimed.push(item);
    }
  }
  return { unread, untimed };
}

// silent：TTSを使わず無音で作る講義。音声の未生成はエラーにせず、表示時間（plannedSeconds）で総尺を測る。
export async function checkLecture(name = 'demo', { production = false, silent = false, lecture = null } = {}) {
  lecture ??= await loadLecture(name);
  const errors = [], warnings = [], issues = [];
  const finalSeverity = production ? 'error' : 'warning';
  const add = (severity, message, slideId = null, { label = slideId, ...target } = {}) => {
    (severity === 'error' ? errors : warnings).push(label ? `${label}: ${message}` : message);
    issues.push({ severity, message, slideId, ...target });
  };
  const slideIds = new Set(lecture.slides.map(slide => slide.id));
  for (const message of validateDeckStructure(lecture)) {
    const colon = message.indexOf(': ');
    const id = message.slice(0, colon);
    if (slideIds.has(id)) add('error', message.slice(colon + 2), id);
    else add('error', message);
  }
  const config = await loadTtsConfig();
  const audio = await audioManifest(name, lecture, config);
  let duration = 0;
  for (const [index, slide] of lecture.slides.entries()) {
    const item = audio[slide.id];
    if (!slide.narration.trim()) add(finalSeverity, '台本が空欄です', slide.id, { field: 'narration' });
    if (!item.ready && !silent) add(finalSeverity, item.reason, slide.id);
    const seconds = !silent && item.ready ? item.duration : slide.plannedSeconds;
    duration += seconds + (index < lecture.slides.length - 1 ? slide.gapAfter : 0);
    for (const cue of slide.cues) if (cue.at >= seconds) {
      const elementKey = cue.target === 'note' ? 'note'
        : slide.shapes?.some(item => item.id === cue.target) ? `shape:${cue.target}` : `block:${cue.target}`;
      add('error', `表示タイミング「${cue.target}」（${cue.at}秒）が終了（${seconds}秒）以降です`, slide.id, { elementKey, field: 'cue' });
    }
    if (motionPlan(lecture, slide, seconds).some(item => item.short)) add('warning', 'アニメーションが終了までに収まりません。最後の表示タイミングを早めてください', slide.id);
    // 要素数の目安。カテゴリD（isDense）は本文6つ・フロー図5つまで。図解は DIAGRAM_BLOCKS の上限。
    const most = { document: 200, agenda: 6, bars: 6, ...Object.fromEntries(Object.entries(DIAGRAM_BLOCKS).map(([key, range]) => [key, range[1]])) }[slide.layout] ?? (isDense(lecture) ? (slide.layout === 'flow' ? 5 : 6) : 4);
    if (slide.blocks.length > most) add('warning', '要素が多いためレイアウトを確認してください', slide.id);
    if (!silent && item.ready && item.peak >= 0.999) add('warning', '音声ピークが上限付近です。音割れを試聴で確認してください', slide.id);
  }
  const images = await imageManifest(name, lecture);
  const pendingImages = [], revisions = [];
  for (const [id, item] of Object.entries(images)) {
    const [slideId, blockId] = id.split(':');
    const subject = blockId ? `「${blockId}」の画像` : '画像';
    const elementKey = blockId ? `block:${blockId}` : 'image';
    if (!item.ready) {
      pendingImages.push(id);
      issues.push({ severity: finalSeverity, message: `${subject}が未生成です`, slideId, elementKey });
      continue;
    }
    if (item.revision) {
      revisions.push(id);
      issues.push({ severity: finalSeverity, message: `${subject}の修正依頼が未完了です`, slideId, elementKey });
    }
    for (const problem of item.labelProblems) add(finalSeverity, `${problem}（Codexに REQUEST.md のラベル位置の作成を依頼）`, slideId, { label: id, elementKey });
  }
  if (revisions.length) (production ? errors : warnings).push(`画像の修正依頼が未完了です（${revisions.join(', ')}）。Codexの修正後に画像を確認し、image.revision を外してください`);
  if (pendingImages.length) (production ? errors : warnings).push(`画像が未生成です（${pendingImages.join(', ')}）。npm run images -- --lecture ${name} で依頼書を作り、Codexに生成を依頼してください`);
  if (lecture.source) { try { await access(join(ROOT, lecture.source)); } catch { add('warning', `元資料 ${lecture.source} が見つかりません`); } }
  const shapes = shapeNotices(lecture);
  const outline = lecture.slides.map((slide, index) => ({
    page: index + 1, title: plainText(slide.title), layout: slide.layout
  }));
  for (const item of shapes.unread) add('warning', `追加した文字「${item.text}」はナレーションで読まれていません`, item.slide, { elementKey: `shape:${item.id}` });
  for (const item of shapes.untimed) add('warning', `追加した${item.name}の表示タイミングが未設定です（スライドの最初から表示されます）`, item.slide, { elementKey: `shape:${item.id}`, field: 'cue' });
  const ready = Object.values(audio).filter(item => item.ready).length;
  const deviation = Math.abs(duration - lecture.targetSeconds) / lecture.targetSeconds;
  if (deviation > 0.15) add(finalSeverity, `総尺 ${duration.toFixed(2)}秒 / 目標 ${lecture.targetSeconds}秒（許容差15%を超過）`);
  if (!silent && ready !== lecture.slides.length) add('warning', '総尺には未生成スライドの予定秒数を含みます');
  return { name, title: lecture.title, mode: production ? 'production' : 'preview', silent, passed: !errors.length, generatedAt: new Date().toISOString(), slides: lecture.slides.length, outline, audioReady: ready, duration: +duration.toFixed(3), targetSeconds: lecture.targetSeconds, errors, warnings, issues, shapes, audio };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = await checkLecture(argumentValue(process.argv, '--lecture', 'demo'), { production: process.argv.includes('--production'), silent: process.argv.includes('--silent') });
    await writeJson(join(await ensureLectureReports(report.name), 'qa.json'), report);
    console.log(`${report.passed ? 'PASS' : 'FAIL'} (${report.mode}${report.silent ? "・無音" : ""}) ${report.title} / 音声 ${report.audioReady}/${report.slides} / ${report.duration}秒`);
    for (const message of report.errors) console.log(`ERROR: ${message}`);
    for (const message of report.warnings) console.log(`要確認: ${message}`);
    if (!report.passed) process.exitCode = 1;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
