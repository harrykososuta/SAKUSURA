export const SOURCE_LIMIT = 12;

export function sourceUrl(value) {
  if (!/^https?:\/\//i.test(value ?? '')) return null;
  try {
    const url = new URL(value);
    return url.username || url.password ? null : url.href;
  } catch { return null; }
}

export function validateSlideSources(sources) {
  if (sources === undefined) return [];
  if (!Array.isArray(sources) || sources.length > SOURCE_LIMIT) return [`出典は1ページにつき${SOURCE_LIMIT}件までです`];
  const errors = [];
  for (const [index, source] of sources.entries()) {
    const prefix = `出典 ${index + 1}`;
    if (!source || typeof source.title !== 'string' || !source.title.trim() || source.title.length > 400) { errors.push(`${prefix}の名称を1〜400文字で入力してください`); continue; }
    if (source.locator !== undefined && (typeof source.locator !== 'string' || source.locator.length > 300)) errors.push(`${prefix}の該当箇所は300文字以内です`);
    if (source.url !== undefined && (typeof source.url !== 'string' || source.url.length > 1000 || !sourceUrl(source.url))) errors.push(`${prefix}のURLは http:// または https:// から入力してください`);
    if (source.public !== undefined && typeof source.public !== 'boolean') errors.push(`${prefix}の公開設定を確認してください`);
    if (source.public && /(?:^|\s)(?:input[/\\]|file:\/\/|[A-Za-z]:[/\\])/i.test(source.title)) errors.push(`${prefix}の公開用の名称にはファイルパスを含めないでください`);
  }
  return errors;
}

export function publicSlideSources(lecture) {
  const references = new Map();
  for (const slide of lecture.slides) {
    for (const { title, url, public: publish } of slide.sources ?? []) {
      if (!publish) continue;
      const href = sourceUrl(url);
      const key = href ? href.replace(/#.*$/, '') : title.trim();
      if (!references.has(key)) references.set(key, { title: title.trim(), ...(href ? { url: href } : {}) });
    }
  }
  return [...references.values()];
}
