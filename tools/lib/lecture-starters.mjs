import { randomUUID } from 'node:crypto';
import { mkdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validateLecture } from '../../src/core.js';
import { STANDARD_DESIGN_ID } from '../../src/design-theme.js';
import { ROOT } from './project.mjs';

const TEMPLATE_ID = 'design-9122c0b9-ba34-486e-bcf8-0758a5f70d22';
const exampleTitle = '伝わる説明を、3ステップで';
const exampleCss = `#stage .layout-flow:has([data-block="point"]) .block-body { min-height: 500px; gap: 28px; padding-inline: 28px; }
#stage .layout-flow:has([data-block="point"]) .block-label,
#stage .layout-statement:has([data-block="answer"]) .block-label { font-size: 42px; }
#stage .layout-flow:has([data-block="point"]) .block-text,
#stage .layout-statement:has([data-block="answer"]) .block-text { font-size: 38px; }
#stage .layout-statement:has([data-block="answer"]) .reveal { min-height: 260px; display: grid; align-content: center; }`;
const block = (id, label, text) => ({ id, label, text });
const slide = (id, layout, title, blocks, times, narration) => ({
  id, layout, title, blocks, narration,
  plannedSeconds: Math.max(5, Math.ceil(narration.length / 5.1), Math.max(0, ...times) + 2),
  gapAfter: 0,
  cues: blocks.map((item, index) => ({ at: times[index], target: item.id })),
});

function buildStarter({ kind, title, design }) {
  const example = kind === 'example';
  const css = [design.css, example ? exampleCss : ''].filter(Boolean).join('\n\n');
  const subtitle = example ? block('intro', 'ミニレッスン', '聞き手が次に取る行動まで伝える') : { id: 'subtitle', text: 'サブタイトル' };
  const cover = slide('001', 'title', title, [subtitle], [0], example ? '聞き手が次に取る行動まで伝えるために、説明の順番を考えてみましょう。' : '');
  const slides = example ? [
    cover,
    slide('002', 'flow', '結論 → 理由 → 次の行動', [
      block('point', '結論', '最初に\n**一番大事なこと**を言う'),
      block('reason', '理由', '**具体例**で\n根拠を伝える'),
      block('action', '次の行動', '聞き手が\n**何をするか**を示す'),
    ], [1, 5, 9], '最初に、一番伝えたいことを言います。次に、具体例で根拠を伝えます。最後に、聞き手が何をするかを示します。'),
    slide('003', 'statement', '最初に伝えるのは何ですか？', [
      block('question', '確認問題', '結論・理由・次の行動のうち、最初に伝えるものを選んでください。'),
      block('answer', '答え', '最初に**結論**を伝えます。聞き手は続く理由を理解しやすくなります。'),
    ], [0, 5], '結論、理由、次の行動のうち、最初に伝えるのは何でしょうか。答えは結論です。先に要点が分かると、続く理由を理解しやすくなります。'),
  ] : [cover];
  return {
    version: 1, title, brand: 'SAKUSURA', rules: 'free', design: design.id,
    ...(css ? { theme: { css } } : {}),
    ...(example ? { motion: 'rich' } : {}),
    targetSeconds: slides.reduce((seconds, item) => seconds + item.plannedSeconds, 0), slides,
  };
}

async function starterDesigns(designStore) {
  const standard = await designStore.get(STANDARD_DESIGN_ID);
  const choices = [{ id: standard.id, name: standard.design.name }];
  const template = await designStore.get(TEMPLATE_ID).catch(error => {
    if (error.code !== 'ENOENT' && error.status !== 404 && error.status !== 410) throw error;
    return null;
  });
  if (template?.design.css) choices.unshift({ id: template.id, name: template.design.name, css: template.design.css });
  return choices;
}

export async function lectureStarterOptions(designStore) {
  const designs = await starterDesigns(designStore);
  return {
    designs: designs.map(({ id, name }) => ({ id, name })),
    example: buildStarter({ kind: 'example', title: exampleTitle, design: designs[0] }),
  };
}

export async function createStarterLecture(body, { designStore, directory = join(ROOT, 'lectures') }) {
  const invalid = message => Object.assign(new Error(message), { status: 400 });
  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > 60 || /[\u0000-\u001f]/.test(title)) {
    throw invalid('講義のタイトルを1〜60文字で入力してください。');
  }
  if (!['blank', 'example'].includes(body.kind)) throw invalid('講義の作り方を選んでください。');
  const design = (await starterDesigns(designStore)).find(item => item.id === body.design);
  if (!design) throw invalid('デザインを選び直してください。');
  const lecture = buildStarter({ kind: body.kind, title, design });
  if (validateLecture(lecture).length) throw new Error('INVALID_STARTER_LECTURE');

  await mkdir(directory, { recursive: true });
  const name = `lecture-${randomUUID()}`;
  const root = join(directory, name);
  await mkdir(root); // 既存の講義を上書きしない。
  const temporary = join(root, '.lecture.tmp');
  try {
    await writeFile(temporary, `${JSON.stringify(lecture, null, 2)}\n`, { flag: 'wx' });
    if (lecture.theme) await writeFile(join(root, 'theme.css'), lecture.theme.css, { flag: 'wx' });
    await rename(temporary, join(root, 'lecture.json'));
  } catch (error) {
    await Promise.allSettled([unlink(temporary), unlink(join(root, 'theme.css'))]);
    await rmdir(root).catch(() => {});
    throw error;
  }
  return { name };
}
