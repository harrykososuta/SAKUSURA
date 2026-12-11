export const FORMAT_FONTS = {
  noto: ['Noto Sans JP', '"Noto Sans JP", "Yu Gothic UI", Meiryo, sans-serif'],
  gothic: ['游ゴシック', '"Yu Gothic", "Yu Gothic UI", Meiryo, sans-serif'],
  biz: ['BIZ UDPゴシック', '"BIZ UDPGothic", Meiryo, sans-serif'],
  meiryo: ['メイリオ', 'Meiryo, "Yu Gothic UI", sans-serif'],
  mincho: ['游明朝', '"Yu Mincho", "MS PMincho", serif'],
  arial: ['Arial', 'Arial, Meiryo, sans-serif'],
  georgia: ['Georgia', 'Georgia, "Yu Mincho", serif'],
  mono: ['Consolas', 'Consolas, "BIZ UDGothic", monospace'],
};

const optionLabels = fonts => Object.fromEntries(Object.entries(fonts).map(([id, [label]]) => [id, label]));
export const FORMAT_FIELDS = {
  fontFamily: { label: 'フォント', choices: optionLabels(FORMAT_FONTS) },
  fontSize: { label: '文字サイズ（px）', range: [8, 240, 1] },
  color: { label: '文字色', color: true },
  fontWeight: { label: '太さ', choices: { normal: '通常', bold: '太字' } },
  fontStyle: { label: 'スタイル', choices: { normal: '通常', italic: '斜体' } },
  decoration: { label: '装飾', choices: { none: 'なし', underline: '下線', 'line-through': '取り消し線' } },
  textAlign: { label: '文字揃え', choices: { left: '左揃え', center: '中央揃え', right: '右揃え' } },
  lineHeight: { label: '行間（倍）', range: [0.8, 3, 0.1] },
  letterSpacing: { label: '字間（px）', range: [-4, 24, 0.1] },
  fill: { label: '塗りつぶし', color: true },
  stroke: { label: '線の色', color: true },
  strokeWidth: { label: '線の太さ（px）', range: [1, 24, 1] },
  strokeStyle: { label: '線の種類', choices: { solid: '実線', dashed: '破線', dotted: '点線' } },
  radius: { label: '角の丸み（px）', range: [0, 240, 1] },
  opacity: { label: '不透明度（％）', range: [0, 100, 1] },
  angle: { label: '回転（度）', range: [-180, 180, 1] },
};

const text = ['fontFamily', 'fontSize', 'color', 'fontWeight', 'fontStyle', 'decoration', 'textAlign', 'lineHeight', 'letterSpacing'];
const common = ['opacity', 'angle'];
const line = ['stroke', 'strokeWidth', 'strokeStyle', ...common];
const byKind = { text: [...text, ...common], image: common, rect: ['fill', ...line, 'radius'], circle: ['fill', ...line], line, arrow: line };

export function formatOnlyText(slide, key) {
  if (key === 'eyebrow' || key === 'brand') return true;
  if (key === 'deck-number') return slide.layout === 'title';
  if (key === 'center') return slide.layout === 'cycle';
  if (/^column:\d+$/.test(key)) return slide.layout === 'table' && Number(key.slice(7)) < (slide.columns?.length ?? 0);
  const person = /^person:(.+)\.(name|text)$/.exec(key);
  return !!person && Array.isArray(slide.people) && slide.people.some(item => item?.id === person[1]);
}

export function fieldsForElement(slide, key) {
  if (formatOnlyText(slide, key)) return text;
  if (key === 'title' || (key === 'note' && slide.note)) return byKind.text;
  if (key === 'image' && slide.image) return byKind.image;
  if (key.startsWith('shape:') && Array.isArray(slide.shapes)) {
    const shape = slide.shapes.find(item => item && `shape:${item.id}` === key);
    return Object.hasOwn(byKind, shape?.kind) ? byKind[shape.kind] : [];
  }
  if (key.startsWith('block:') && Array.isArray(slide.blocks)) {
    const block = slide.blocks.find(item => item && `block:${item.id}` === key);
    if (block) return slide.layout === 'document' && block.image ? byKind.image : byKind.text;
  }
  return [];
}

export function validFormatValue(field, value) {
  const spec = Object.hasOwn(FORMAT_FIELDS, field) ? FORMAT_FIELDS[field] : null;
  if (!spec) return false;
  if (spec.choices) return typeof value === 'string' && Object.hasOwn(spec.choices, value);
  if (spec.color) return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
  const [min, max, step] = spec.range;
  return Number.isFinite(value) && value >= min && value <= max && (step !== 1 || Number.isInteger(value));
}

export function validateFormatting(slide) {
  if (slide.formatting === undefined) return [];
  if (!slide.formatting || typeof slide.formatting !== 'object' || Array.isArray(slide.formatting)) return ['formatting は要素ごとの書式です'];
  const errors = [];
  for (const [key, fields] of Object.entries(slide.formatting)) {
    const allowed = fieldsForElement(slide, key);
    if (!allowed.length || !fields || typeof fields !== 'object' || Array.isArray(fields)) { errors.push(`formatting: 不明な要素 ${key}`); continue; }
    for (const [field, value] of Object.entries(fields)) {
      if (!allowed.includes(field) || !validFormatValue(field, value)) errors.push(`formatting: ${key}.${field} の値が不正です`);
    }
  }
  return errors;
}

export function textElements(element) {
  if (element.matches('[data-format-element], .shape-text, .slide-note')) return [element];
  return [...element.querySelectorAll('.heading-text, .block-label, .block-text, .block-detail, .bar-value, .code-line, .term-command, .term-output')];
}

export function applyElementFormat(element, format, unit = 1) {
  if (!format) return;
  const set = (el, key, value) => el.style.setProperty(key, String(value), 'important');
  if (format.angle !== undefined) set(element, 'rotate', `${format.angle}deg`);
  if (format.opacity !== undefined) set(element, 'filter', `opacity(${format.opacity}%)`);
  if (format.fill) { set(element, 'background-color', format.fill); element.dataset.formatFill = ''; }
  if (format.stroke) set(element, '--shape', format.stroke);
  if (format.strokeWidth !== undefined) set(element, '--shape-width', `${format.strokeWidth}px`);
  if (format.strokeStyle) set(element, '--shape-style', format.strokeStyle);
  if (format.radius !== undefined) set(element, 'border-radius', `${format.radius}px`);
  if (!text.some(key => format[key] !== undefined)) return;
  const targets = textElements(element);
  // Preserve the heading's line box, while leaving its automatic section number independent.
  if (element.matches('h1') && format.fontSize !== undefined) {
    set(element, 'font-size', `${format.fontSize / unit}px`); element.dataset.formatSize = '';
  }
  for (const node of targets) {
    const descendants = [...node.querySelectorAll('span, b, strong, small')].filter(child => !child.closest('[aria-hidden="true"]'));
    if (format.fontFamily) {
      set(node, 'font-family', FORMAT_FONTS[format.fontFamily][1]); node.dataset.formatFont = '';
      for (const child of descendants) set(child, 'font-family', 'inherit');
    }
    if (format.fontSize !== undefined) {
      set(node, 'font-size', `${format.fontSize / unit}px`); node.dataset.formatSize = '';
      for (const child of descendants) set(child, 'font-size', 'inherit');
    }
    if (format.color) {
      set(node, 'color', format.color); node.dataset.formatColor = '';
      for (const child of descendants) set(child, 'color', 'inherit');
    }
    if (format.fontWeight) set(node, 'font-weight', format.fontWeight);
    if (format.fontStyle) set(node, 'font-style', format.fontStyle);
    if (format.decoration) set(node, 'text-decoration', format.decoration);
    if (format.textAlign) {
      set(node, 'text-align', format.textAlign);
      if (node.matches('.heading-text, native-text')) set(node, 'display', 'block');
      if (node.classList.contains('heading-text') && element.matches('h1')) set(node, 'flex', '1 1 auto');
    }
    if (format.lineHeight !== undefined) set(node, 'line-height', format.lineHeight);
    if (format.letterSpacing !== undefined) set(node, 'letter-spacing', `${format.letterSpacing / unit}px`);
  }
}

export function applyContentFormatting(content, slide) {
  if (!slide.formatting) return;
  for (const element of content.querySelectorAll('[data-element]')) {
    const unit = element._documentGeometry ? 1920 / slide.document.width : 1;
    applyElementFormat(element, slide.formatting[element.dataset.element], unit);
  }
  for (const element of content.querySelectorAll('[data-format-element]')) {
    applyElementFormat(element, slide.formatting[element.dataset.formatElement]);
  }
}

// ヘッダーはページ送りでDOMを使い回すため、前のページの書式を戻してから描画する。
const headerStyles = new WeakMap();
export function formatHeaderText(element, key, slide) {
  if (headerStyles.has(element)) {
    const original = headerStyles.get(element);
    if (original === null) element.removeAttribute('style'); else element.setAttribute('style', original);
    for (const marker of ['formatFont', 'formatSize', 'formatColor']) delete element.dataset[marker];
    headerStyles.delete(element);
  }
  element.dataset.formatElement = key;
  if (!slide.formatting?.[key]) return;
  headerStyles.set(element, element.getAttribute('style'));
  applyElementFormat(element, slide.formatting[key]);
}
