const clean = value => String(value ?? '').replaceAll('｜', ' - ').replaceAll('　', ' ').replaceAll('■', '').replaceAll('・', '、').replaceAll('**', '');
const line = value => clean(value).replace(/\s+/g, ' ').trim();
const list = value => clean(value).split(/\r?\n/).map(item => item.trim().replace(/^-\s+/, '')).filter(Boolean);
const tagsOf = value => [...new Set(line(value).split(/\s+/).map(tag => tag.replace(/^#+/, '')).filter(Boolean))].map(tag => `#${tag}`).join(' ');

export function publicationProblems(fields) {
  const errors = [];
  if (!/^\d{1,4}$/.test(fields.number)) errors.push('演題番号を半角数字で入力してください。');
  if (![fields.title, fields.subtitle, fields.series, fields.intro].every(value => line(value))) errors.push('講義タイトル・サブタイトル・シリーズ・導入文を入力してください。');
  const points = list(fields.points);
  if (points.length < 4 || points.length > 6) errors.push('ポイントを1行に1項目、4〜6項目で入力してください。');
  if (!tagsOf(fields.tags)) errors.push('ハッシュタグを入力してください。');
  return errors;
}

function timeStamp(seconds) {
  const whole = Math.floor(seconds + 1e-8), pad = value => String(value).padStart(2, '0');
  const hours = Math.floor(whole / 3600), minutes = Math.floor(whole / 60) % 60;
  return `${hours ? `${pad(hours)}:` : ''}${pad(minutes)}:${pad(whole % 60)}`;
}

export function describeVideo(video, fields) {
  const title = `#${line(fields.number)} ${line(fields.title)} - ${line(fields.subtitle)} [${line(fields.series)}]`;
  const points = list(fields.points).map(value => `- ${line(value)}`).join('\n');
  const chapters = video.chapters.map(({ title, seconds }, index) => `${timeStamp(seconds)} ${index ? `${String(index).padStart(2, '0')}. ` : 'オープニング: '}${line(title)}`).join('\n');
  const refs = video.references.map(({ title, url }) => `- ${line(title)}${url ? ` ${url}` : ''}`).join('\n');
  const tags = tagsOf(fields.tags);
  const intro = clean(fields.intro).trim().split(/\r?\n\s*\r?\n/).map(line).join('\n\n');
  const text = [
    title, intro, `[この動画のポイント]\n${points}`, `[目次（チャプター）]\n${chapters}`, `[出典・参考]${refs ? `\n${refs}` : ''}`, tags,
  ].join('\n\n') + '\n';
  return { title, text };
}
