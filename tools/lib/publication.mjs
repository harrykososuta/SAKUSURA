import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { CATEGORIES, plainText } from '../../src/core.js';
import { describeVideo, publicationProblems } from '../../src/publication.js';
import { publicSlideSources } from '../../src/slide-sources.js';
import { ROOT, inputHash, readJson, slugOf } from './project.mjs';

const exportsDirectory = join(ROOT, 'exports');
const fields = ['number', 'title', 'subtitle', 'series', 'intro', 'points', 'tags'];
// 出典の追加だけなら、撮影した内容と同じ版として公開用文献を更新できる。
const contentHash = lecture => inputHash({ ...lecture, slides: lecture.slides.map(({ sources, ...slide }) => slide) });
const chapterName = slide => {
  const title = plainText(slide.title);
  return slide.layout === 'takehome' && !/take home message/i.test(title) ? `Take Home Message - ${title}` : title;
};

export function videoPublicationTimeline(lecture, plan, fps, silent) {
  let frame = 0;
  const chapters = plan.map((item, index) => {
    const chapter = { title: chapterName(lecture.slides[index]), seconds: frame / fps };
    frame += item.frames;
    return chapter;
  });
  const title = plainText(lecture.title).replace(/^#\d+\s*/, '');
  const summary = lecture.slides.filter(slide => ['takehome', 'agenda'].includes(slide.layout))
    .flatMap(slide => slide.blocks.map(block => plainText(block.text || block.label)));
  const headings = chapters.slice(1).map(item => item.title);
  const points = [...new Set([...summary, ...headings].map(item => item.trim()).filter(Boolean))].slice(0, 6);
  const series = CATEGORIES[lecture.category]?.name || 'SAKUSURA';
  const intro = `「${title}」の講義です。${points[0] ? `まず「${points[0].replace(/[。！？]+$/, '')}」から確認します。` : 'スライドに沿ってテーマを解説します。'}`;
  return {
    version: 1, silent, seconds: frame / fps, contentHash: contentHash(lecture), chapters, references: publicSlideSources(lecture),
    form: { number: String(lecture.number ?? ''), title, subtitle: points[0] ?? '', series, intro, points: points.join('\n'), tags: series.replace(/\s+/g, '') },
  };
}

// チャプター情報はMP4の横に置かず、書き出し先の隠しフォルダー .chapters にしまう（以前の版はMP4の横）。
const TIMELINE_DIR = '.chapters';
const timelineName = video => basename(video).replace(/\.mp4$/, '.chapters.json');
export const timelinePath = video => join(dirname(video), TIMELINE_DIR, timelineName(video));
const legacyTimelinePath = video => video.replace(/\.mp4$/, '.chapters.json');
const readTimeline = path => readJson(timelinePath(path)).catch(error => {
  if (error.code === 'ENOENT') return readJson(legacyTimelinePath(path));
  throw error;
});

async function timelineDirectory(video) {
  const directory = join(dirname(video), TIMELINE_DIR);
  await mkdir(directory, { recursive: true });
  // Windowsのエクスプローラーでも見えないように隠し属性を付ける（失敗しても書き出しは続ける）。
  if (process.platform === 'win32') await new Promise(done => execFile('attrib', ['+h', directory], { windowsHide: true }, () => done()));
}

export async function saveVideoTimeline(partial, video, data) {
  const { size, mtimeMs } = await stat(partial);
  await timelineDirectory(video);
  const timeline = timelinePath(video);
  await writeFile(timeline, JSON.stringify({ ...data, video: basename(video), size, mtimeMs }) + '\n', 'utf8');
  try { await rename(partial, video); }
  catch (error) { await rm(timeline, { force: true }); throw error; }
}

const filePattern = name => new RegExp(`^${slugOf(name)}_(\\d{3,})\\.mp4$`);
async function readVideo(name, file, lecture, directory) {
  if (typeof file !== 'string' || !filePattern(name).test(file)) return null;
  const path = join(directory, file);
  try {
    const [timeline, video] = await Promise.all([readTimeline(path), stat(path)]);
    if (timeline.version !== 1 || timeline.video !== file || timeline.size !== video.size || timeline.mtimeMs !== video.mtimeMs
      || !timeline.chapters?.length || timeline.chapters[0].seconds !== 0 || !timeline.form
      || !Array.isArray(timeline.references) || !Number.isFinite(timeline.seconds)) return null;
    return {
      file, silent: timeline.silent, seconds: timeline.seconds, chapters: timeline.chapters, form: timeline.form,
      references: timeline.contentHash === contentHash(lecture) ? publicSlideSources(lecture) : timeline.references,
    };
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function listPublicationVideos(name, lecture, directory = exportsDirectory) {
  const files = await readdir(directory).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  const pattern = filePattern(name);
  const videos = files.filter(file => pattern.test(file)).sort((a, b) => Number(b.match(pattern)[1]) - Number(a.match(pattern)[1]));
  return (await Promise.all(videos.map(file => readVideo(name, file, lecture, directory)))).filter(Boolean);
}

export async function exportVideoDescription(name, lecture, body, directory = exportsDirectory) {
  const fail = (message, status = 422) => { throw Object.assign(new Error(message), { status }); };
  if (!fields.every(field => typeof body?.fields?.[field] === 'string' && body.fields[field].length <= 4000)) fail('概要欄の入力内容を確認してください。');
  const errors = publicationProblems(body.fields);
  if (errors.length) fail(errors.join('\n'));
  const video = await readVideo(name, body.video, lecture, directory);
  if (!video) fail('チャプター時刻を確認できるMP4を選んでください。', 404);
  const result = describeVideo(video, body.fields);
  const file = `${slugOf(name)}_description.txt`;
  await mkdir(directory, { recursive: true });
  const temp = join(directory, `.${name}-${randomUUID()}.tmp`);
  try {
    await writeFile(temp, result.text, { encoding: 'utf8', flag: 'wx' });
    await rename(temp, join(directory, file));
  } finally { await rm(temp, { force: true }); }
  return { ...result, file: `exports/${file}` };
}
