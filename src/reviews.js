// スライド添削（位置指定ピンコメント＋手書き赤ペン）の共通データモデルと検証。
// 編集画面と共有ZIPだけで扱い、再生画面・動画・PDFには映さない。
// 座標はすべて 1920×1080 のステージ座標。
export const REVIEW_VERSION = 1;
export const STAGE_WIDTH = 1920;
export const STAGE_HEIGHT = 1080;

export const REVIEW_PEN_COLORS = Object.freeze([
  { id: 'red', label: '赤', value: '#e5252a' },
  { id: 'blue', label: '青', value: '#1f6fe5' },
  { id: 'green', label: '緑', value: '#12a150' },
  { id: 'orange', label: 'オレンジ', value: '#d97706' },
  { id: 'black', label: '黒', value: '#222222' },
]);

export const REVIEW_PEN_WIDTHS = Object.freeze([
  { id: 'thin', label: '細', value: 4 },
  { id: 'medium', label: '中', value: 7 },
  { id: 'thick', label: '太', value: 12 },
]);

const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const MAX_PINS = 500;
const MAX_REPLIES = 50;
const MAX_STROKES = 1000;
const MAX_POINTS = 2000;

export const emptyReviews = () => ({ version: REVIEW_VERSION, pins: [], strokes: [] });

export function createReviewId(prefix = 'rv') {
  const rand = typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}-${rand}`;
}

export function reviewStrokePath(points) {
  if (!Array.isArray(points) || !points.length) return '';
  const [x0, y0] = points[0];
  if (points.length === 1) return `M${x0} ${y0}L${x0 + 0.1} ${y0 + 0.1}`;
  let d = `M${x0} ${y0}`;
  for (let i = 1; i < points.length; i++) d += `L${points[i][0]} ${points[i][1]}`;
  return d;
}

export function reviewSummary(reviews) {
  const pins = Array.isArray(reviews?.pins) ? reviews.pins : [];
  const strokes = Array.isArray(reviews?.strokes) ? reviews.strokes : [];
  const openPins = pins.filter(pin => !pin.resolved).length;
  return {
    totalPins: pins.length,
    openPins,
    resolvedPins: pins.length - openPins,
    strokes: strokes.length,
    hasAny: pins.length > 0 || strokes.length > 0,
  };
}

export function slideReviewSummary(reviews, slideId) {
  const pins = (reviews?.pins ?? []).filter(pin => pin.slideId === slideId);
  const strokes = (reviews?.strokes ?? []).filter(stroke => stroke.slideId === slideId);
  const openPins = pins.filter(pin => !pin.resolved).length;
  return { totalPins: pins.length, openPins, resolvedPins: pins.length - openPins, strokes: strokes.length };
}

const isFiniteInRange = (n, min, max) => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;
const validShortText = (v, max) => typeof v === 'string' && v.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v);

export function validateReviews(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return ['添削データはオブジェクトである必要があります。'];
  const errors = [];
  if (data.version !== REVIEW_VERSION) errors.push(`添削データのバージョン（${data.version}）に対応していません。`);
  if (!Array.isArray(data.pins)) errors.push('pins は配列である必要があります。');
  if (!Array.isArray(data.strokes)) errors.push('strokes は配列である必要があります。');
  if (errors.length) return errors;
  if (data.pins.length > MAX_PINS) errors.push(`添削ピンは最大 ${MAX_PINS} 件までです。`);
  if (data.strokes.length > MAX_STROKES) errors.push(`手書き赤ペンは最大 ${MAX_STROKES} 本までです。`);

  const pinIds = new Set();
  for (const [i, pin] of data.pins.entries()) {
    const p = `pins[${i}]`;
    if (!pin || typeof pin !== 'object' || Array.isArray(pin)) { errors.push(`${p}: オブジェクトではありません`); continue; }
    if (!ID_PATTERN.test(pin.id ?? '') || pinIds.has(pin.id)) errors.push(`${p}: id が不正または重複しています`);
    else pinIds.add(pin.id);
    if (!ID_PATTERN.test(pin.slideId ?? '')) errors.push(`${p}: slideId が不正です`);
    if (!isFiniteInRange(pin.x, 0, STAGE_WIDTH) || !isFiniteInRange(pin.y, 0, STAGE_HEIGHT)) errors.push(`${p}: 座標がスライド範囲外です`);
    if (!validShortText(pin.author ?? '', 60)) errors.push(`${p}: 作成者名は60文字以内で指定してください`);
    if (!validShortText(pin.text ?? '', 2000) || !pin.text.trim()) errors.push(`${p}: コメント本文は1〜2000文字で入力してください`);
    if (typeof pin.resolved !== 'boolean') errors.push(`${p}: resolved は真偽値である必要があります`);
    if (pin.createdAt !== undefined && !validShortText(pin.createdAt, 40)) errors.push(`${p}: createdAt が不正です`);
    if (pin.resolvedAt !== undefined && pin.resolvedAt !== null && !validShortText(pin.resolvedAt, 40)) errors.push(`${p}: resolvedAt が不正です`);
    if (pin.resolvedBy !== undefined && pin.resolvedBy !== null && !validShortText(pin.resolvedBy, 60)) errors.push(`${p}: resolvedBy が不正です`);
    if (pin.replies !== undefined) {
      if (!Array.isArray(pin.replies) || pin.replies.length > MAX_REPLIES) {
        errors.push(`${p}: 返信は最大 ${MAX_REPLIES} 件までです`);
      } else {
        const replyIds = new Set();
        for (const [j, reply] of pin.replies.entries()) {
          if (!reply || typeof reply !== 'object' || Array.isArray(reply)) { errors.push(`${p}.replies[${j}]: オブジェクトではありません`); continue; }
          if (!ID_PATTERN.test(reply.id ?? '') || replyIds.has(reply.id)) errors.push(`${p}.replies[${j}]: id が不正または重複しています`);
          else replyIds.add(reply.id);
          if (!validShortText(reply.author ?? '', 60)) errors.push(`${p}.replies[${j}]: 作成者名が不正です`);
          if (!validShortText(reply.text ?? '', 2000) || !reply.text.trim()) errors.push(`${p}.replies[${j}]: 返信本文は1〜2000文字で入力してください`);
          if (reply.createdAt !== undefined && !validShortText(reply.createdAt, 40)) errors.push(`${p}.replies[${j}]: createdAt が不正です`);
        }
      }
    }
    if (errors.length >= 10) return errors;
  }

  const strokeIds = new Set();
  for (const [i, stroke] of data.strokes.entries()) {
    const s = `strokes[${i}]`;
    if (!stroke || typeof stroke !== 'object' || Array.isArray(stroke)) { errors.push(`${s}: オブジェクトではありません`); continue; }
    if (!ID_PATTERN.test(stroke.id ?? '') || strokeIds.has(stroke.id)) errors.push(`${s}: id が不正または重複しています`);
    else strokeIds.add(stroke.id);
    if (!ID_PATTERN.test(stroke.slideId ?? '')) errors.push(`${s}: slideId が不正です`);
    if (!COLOR_PATTERN.test(stroke.color ?? '')) errors.push(`${s}: 色コード（#RRGGBB）が不正です`);
    if (!isFiniteInRange(stroke.width, 1, 32)) errors.push(`${s}: 線の太さは1〜32で指定してください`);
    if (stroke.author !== undefined && !validShortText(stroke.author, 60)) errors.push(`${s}: 作成者名が不正です`);
    if (stroke.createdAt !== undefined && !validShortText(stroke.createdAt, 40)) errors.push(`${s}: createdAt が不正です`);
    if (!Array.isArray(stroke.points) || !stroke.points.length || stroke.points.length > MAX_POINTS) {
      errors.push(`${s}: 座標点は1〜${MAX_POINTS}個で指定してください`);
    } else {
      for (const point of stroke.points) {
        if (!Array.isArray(point) || point.length !== 2 || !isFiniteInRange(point[0], 0, STAGE_WIDTH) || !isFiniteInRange(point[1], 0, STAGE_HEIGHT)) {
          errors.push(`${s}: 座標点がスライド範囲外です`);
          break;
        }
      }
    }
    if (errors.length >= 10) return errors;
  }
  return errors;
}
