const pathPattern = /^(?:slide\.(?:title|eyebrow|note|center|columns\.\d+)|lecture\.brand|block:[^.:]+\.(?:text|label|detail|cells\.\d+)|person:[^.:]+\.(?:name|text)|shape:[^.:]+\.text)$/;
export const rangeFields = ['color', 'fontWeight'];
export const rangeText = (path, value) => {
  const text = String(value ?? '');
  return path === 'slide.eyebrow' || path === 'lecture.brand' ? text : text.replaceAll('**', '');
};

export function rangeTargets(stage, slide) {
  const targets = new Map();
  const add = (node, path) => { if (node) targets.set(path, node); };
  for (const [selector, path] of [['.heading-text', 'slide.title'], ['#eyebrow', 'slide.eyebrow'], ['#brand', 'lecture.brand'], ['.slide-note', 'slide.note'], ['.cycle-center', 'slide.center']]) {
    add(stage.querySelector(selector), path);
  }
  stage.querySelectorAll('.table-column').forEach((node, i) => add(node, `slide.columns.${i}`));
  for (const node of stage.querySelectorAll('[data-element^="block:"]')) {
    const key = node.dataset.element;
    add(node.querySelector('.block-label'), `${key}.label`);
    add(node.querySelector('.block-detail'), `${key}.${slide.layout === 'bars' ? 'text' : 'detail'}`);
    node.querySelectorAll('.block-text').forEach((child, i) => add(child,
      slide.layout === 'table' && i > 0 ? `${key}.cells.${i - 1}` : `${key}.text`));
  }
  stage.querySelectorAll('.person').forEach((node, i) => {
    const person = slide.people[i];
    add(node.querySelector('.person-name'), `person:${person.id}.name`);
    add(node.querySelector('.block-text'), `person:${person.id}.text`);
  });
  for (const node of stage.querySelectorAll('.shape-text')) add(node, `${node.dataset.element}.text`);
  return targets;
}

// Preserve formatting on the unchanged text before and after an edit.
export function spansForText(entry, source) {
  if (!entry) return [];
  if (entry.source === source) return entry.spans;
  let prefix = 0, suffix = 0;
  const old = entry.source;
  while (prefix < old.length && prefix < source.length && old[prefix] === source[prefix]) prefix++;
  while (suffix < old.length - prefix && suffix < source.length - prefix
    && old[old.length - 1 - suffix] === source[source.length - 1 - suffix]) suffix++;
  const delta = source.length - old.length;
  return entry.spans.flatMap(span => {
    const kept = [];
    if (span.start < prefix) kept.push({ ...span, end: Math.min(span.end, prefix) });
    if (span.end > old.length - suffix) kept.push({
      ...span, start: Math.max(span.start, old.length - suffix) + delta, end: span.end + delta,
    });
    return kept;
  });
}

export function setTextRange(slide, { path, source, start, end }, fields) {
  const before = spansForText(slide.textRanges?.[path], source);
  const stops = [...new Set([start, end, ...before.flatMap(span => [span.start, span.end])])].sort((a, b) => a - b);
  const spans = [];
  let index = 0;
  for (let i = 0; i < stops.length - 1; i++) {
    const left = stops[i], right = stops[i + 1];
    while (before[index]?.end <= left) index++;
    const previous = before[index]?.start <= left ? before[index] : {};
    const range = left >= start && right <= end ? { ...previous, ...fields } : previous;
    const { color, fontWeight } = range;
    if (!color && !fontWeight) continue;
    const last = spans.at(-1);
    if (last?.end === left && last.color === color && last.fontWeight === fontWeight) last.end = right;
    else spans.push({ start: left, end: right, ...(color && { color }), ...(fontWeight && { fontWeight }) });
  }
  if (spans.length) {
    slide.textRanges ??= {};
    slide.textRanges[path] = { source, spans };
  } else if (slide.textRanges) {
    delete slide.textRanges[path];
    if (!Object.keys(slide.textRanges).length) delete slide.textRanges;
  }
}

export function updateTextRangeSources(stage, slide) {
  if (!slide.textRanges) return;
  for (const [path, node] of rangeTargets(stage, slide)) {
    const entry = slide.textRanges[path], source = node.textContent;
    if (!entry || entry.source === source) continue;
    const spans = spansForText(entry, source);
    if (spans.length) slide.textRanges[path] = { source, spans }; else delete slide.textRanges[path];
  }
  if (!Object.keys(slide.textRanges).length) delete slide.textRanges;
}

export function validateTextRanges(slide) {
  const ranges = slide.textRanges;
  if (ranges === undefined) return [];
  const invalid = ['文字範囲の書式が不正です'];
  if (!ranges || typeof ranges !== 'object' || Array.isArray(ranges)) return invalid;
  for (const [path, entry] of Object.entries(ranges)) {
    if (!pathPattern.test(path) || typeof entry?.source !== 'string' || !Array.isArray(entry.spans)) return invalid;
    let previous = 0;
    for (const span of entry.spans) {
      if (!Number.isSafeInteger(span?.start) || !Number.isSafeInteger(span.end) || span.start < previous
        || span.end <= span.start || span.end > entry.source.length
        || (span.color === undefined && span.fontWeight === undefined)
        || (span.color !== undefined && (typeof span.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(span.color)))
        || (span.fontWeight !== undefined && !['normal', 'bold'].includes(span.fontWeight))) return invalid;
      previous = span.end;
    }
  }
  return [];
}

export function renderTextRanges(stage, slide) {
  if (!slide.textRanges) return;
  for (const [path, node] of rangeTargets(stage, slide)) {
    if (!Object.hasOwn(slide.textRanges, path)) continue;
    const spans = spansForText(slide.textRanges[path], node.textContent);
    if (!spans.length) continue;
    const walker = node.ownerDocument.createTreeWalker(node, 4);
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    let offset = 0, index = 0;
    for (const text of texts) {
      const value = text.data, next = offset + value.length;
      const pieces = [];
      let cursor = offset;
      while (index < spans.length && spans[index].start < next) {
        const span = spans[index], left = Math.max(offset, span.start), right = Math.min(next, span.end);
        if (left > cursor) pieces.push(value.slice(cursor - offset, left - offset));
        const el = node.ownerDocument.createElement('span');
        if (span.color) el.style.setProperty('color', span.color, 'important');
        if (span.fontWeight) el.style.setProperty('font-weight', span.fontWeight, 'important');
        el.textContent = value.slice(left - offset, right - offset);
        pieces.push(el);
        cursor = right;
        if (span.end > next) break;
        index++;
      }
      if (pieces.length) {
        if (cursor < next) pieces.push(value.slice(cursor - offset));
        text.replaceWith(...pieces);
      }
      offset = next;
    }
  }
}
