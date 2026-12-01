// 講義をPDF（16:9・1スライド1ページ）にする。文字は画像にせずテキストのまま残すので、選択・検索ができる。
// 1. 録画モードの画面（1920×1080）で各スライドを最後まで進め、要点・図・動きを最終状態にして画面の要素を写し取る。
// 2. 写し取ったスライドを1ページずつ並べ、ChromeのPDF印刷（Page.printToPDF）で1つのPDFにする。
// npm run pdf（tools/pdf.mjs）と、スタジオの再生画面の「PDFを書き出す」（server.mjs が base を渡して呼ぶ）で使う。
import { loadLecture } from './project.mjs';
import { launchBrowser, until, sleep } from './browser.mjs';
import { cueState } from '../../src/core.js';

export const pdfFileOf = name => `${name}.pdf`;

// 写し取ったスライドどうしで、図（SVG）のグラデーションや矢印のIDが重ならないよう、ページごとに名前を変える。
const CLONE_SLIDE = `(page => {
  const shell = document.getElementById('stage-shell').cloneNode(true);
  const ids = new Map();
  for (const el of shell.querySelectorAll('svg [id], svg[id]')) { const id = el.id; ids.set(id, id + '__p' + page); el.id = ids.get(id); }
  if (ids.size) for (const el of shell.querySelectorAll('*')) for (const attr of [...el.attributes]) {
    if (!attr.value.includes('#')) continue;
    const value = attr.value.replace(/url\\(\\s*(['"]?)#([^'")\\s]+)\\1\\s*\\)/g, (all, q, id) => ids.has(id) ? 'url(#' + ids.get(id) + ')' : all)
      .replace(/^#(.+)$/, (all, id) => /href$/i.test(attr.name) && ids.has(id) ? '#' + ids.get(id) : all);
    if (value !== attr.value) el.setAttribute(attr.name, value);
  }
  shell.removeAttribute('tabindex'); shell.style.cssText = '';
  shell.querySelector('#stage').style.transform = 'none';

  // PDFは全要点が出そろった配布資料として印刷するため、focus アニメーション等による薄暗い状態（opacity < 1）を解除してすべて鮮明にする。
  for (const el of shell.querySelectorAll('#slide-content [data-block], #slide-content .reveal')) {
    el.classList.add('visible');
    el.style.opacity = '1';
    el.style.transform = 'none';
    el.style.filter = 'none';
    for (const child of el.children) {
      if (child.style && child.style.opacity && child.style.opacity !== '1') child.style.opacity = '1';
    }
  }

  const page$ = document.createElement('div'); page$.className = 'pdf-page'; page$.append(shell);
  (window.__pdfPages ??= []).push(page$);
  return true;
})`;

// 画面の操作部分を外し、写し取ったスライドだけを並べた印刷用の文書にする。プレイヤーの再描画が写しに触れないよう止める。
const BUILD_PRINT = `(() => {
  slideStudio.player.pause?.();
  window.requestAnimationFrame = () => 0;
  const style = document.createElement('style');
  style.textContent = '@page{size:1920px 1080px;margin:0}' +
    'html,body{margin:0!important;padding:0!important;width:1920px!important;height:auto!important;overflow:visible!important;background:#fff!important}' +
    '.pdf-page{width:1920px;height:1080px;position:relative;overflow:hidden;break-after:page;page-break-after:always}' +
    '.pdf-page:last-child{break-after:auto;page-break-after:auto}' +
    '.pdf-page #stage-shell{position:relative!important;width:1920px!important;height:1080px!important;border-radius:0!important;box-shadow:none!important;outline:none!important}' +
    '.pdf-page #stage{transform:none!important}.pdf-page .film-progress{display:none!important}' +
    '*,*::before,*::after{transition:none!important;animation-play-state:paused!important}' +
    '.pdf-page #slide-content [data-block],.pdf-page #slide-content .reveal,.pdf-page #slide-content [data-block] > *,.pdf-page #slide-content .reveal > *{opacity:1!important;transform:none!important;filter:none!important;visibility:visible!important}' +
    '.pdf-page .motion-placeholder{display:none!important}';
  document.head.append(style);
  document.body.replaceChildren(...window.__pdfPages);
  return document.fonts.ready.then(() => [...document.images].every(img => img.complete));
})()`;

// 印刷用文書の各ページで、見出し・要点がページ外や下端の帯（左下表題・ページ番号）へはみ出していないかを返す。
const PDF_LAYOUT = `JSON.stringify([...document.querySelectorAll('.pdf-page')].map((page, index) => {
  const p = page.getBoundingClientRect(), footer = page.querySelector('.slide-footer')?.getBoundingClientRect();
  const document$ = !!page.querySelector('.layout-document');
  const issues = [];
  for (const block of page.querySelectorAll('#slide-content h1, #slide-content [data-block]')) {
    const el = block.matches('.layout-timeline .blocks > [data-block]') ? block.querySelector('.block-body') || block : block;
    const r = el.getBoundingClientRect(), text = (el.textContent || el.querySelector('img')?.alt || '画像').trim().slice(0, 30);
    if (!r.width && !r.height) continue;
    if (r.left < p.left - 1 || r.right > p.right + 1 || r.top < p.top - 1 || r.bottom > p.bottom + 1) issues.push('ページ外: ' + text);
    else if (!document$ && footer && el.tagName !== 'H1' && r.bottom > footer.top - 10 + 1) issues.push('下端の帯に重なる: ' + text);
    if (el.clientWidth && el.scrollWidth > el.clientWidth + 2) issues.push('枠の幅を超える: ' + text);
    if (!document$ && el.clientHeight && el.scrollHeight > el.clientHeight + 2) issues.push('枠の高さを超える: ' + text);
  }
  return { page: index + 1, issues };
}).filter(item => item.issues.length))`;
// PDF のページ数（ページツリーの /Count の最大値）。
export const pdfPageCount = buffer => Math.max(0, ...[...buffer.toString('latin1').matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)|\/Count\s+(\d+)[^>]*?\/Type\s*\/Pages\b/g)].map(match => Number(match[1] ?? match[2])));

export async function exportPdf(name, { base, log = () => {}, onLayout } = {}) {
  const lecture = await loadLecture(name); // 講義名と lecture.json を先に確かめる。
  let server, session;
  try {
    if (!base) {
      // server.mjs はこのファイルを読み込むため、循環しないよう実行時に読み込む。
      const { createStudioServer } = await import('../server.mjs');
      server = await createStudioServer({ port: 0 });
      base = `http://127.0.0.1:${server.address().port}`;
    }
    session = await launchBrowser();
    const { cdp, sessionId } = session;
    await cdp.send('Page.navigate', { url: `${base}/?lecture=${encodeURIComponent(name)}&record=1` }, sessionId);
    await until(() => cdp.evaluate(`window.slideStudio?.player?.lecture && new URLSearchParams(location.search).get('lecture') === ${JSON.stringify(name)}`), 'プレイヤーを読み込めません');
    // 動画の書き出しと同じく、要点のフェードを止めて時刻どおりに描く。各スライドは最後まで進めた状態（要点も動きも出そろった画面）にする。
    await cdp.evaluate("document.fonts.ready.then(() => { const style = document.createElement('style'); style.textContent = '.reveal{transition:none!important}.film-progress{display:none!important}'; document.head.append(style); slideStudio.frames = true; return true; })");
    for (const [index, slide] of lecture.slides.entries()) {
      const duration = await cdp.evaluate(`slideStudio.player.load(${index}); slideStudio.player.seek(slideStudio.player.duration); slideStudio.player.duration`);
      const expected = JSON.stringify(JSON.stringify([...cueState(slide.cues, duration)].sort()));
      await until(() => cdp.evaluate(`document.body.dataset.slide === ${JSON.stringify(slide.id)} && JSON.stringify([...document.querySelectorAll('[data-block].visible')].map(el => el.dataset.block).sort()) === ${expected}`), `スライド${slide.id}の表示が最後の状態になりません`);
      await until(() => cdp.evaluate("[...document.querySelectorAll('#slide-content img')].every(img => img.complete && img.naturalWidth > 0)"), `スライド${slide.id}の画像を読み込めません`);
      await cdp.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      await sleep(60);
      await cdp.evaluate(`${CLONE_SLIDE}(${index + 1})`);
      log(`写し ${slide.id}`);
    }
    await until(() => cdp.evaluate(BUILD_PRINT), 'PDF用の画面を準備できません');
    await cdp.evaluate('new Promise(resolve => setTimeout(resolve, 200))');
    // Harness の PDF 検査用：印刷のレイアウト（print メディア）で、各ページの文字がページ・下端の帯からはみ出していないか測る。
    if (onLayout) {
      await cdp.send('Emulation.setEmulatedMedia', { media: 'print' }, sessionId);
      await cdp.evaluate('new Promise(resolve => setTimeout(resolve, 200))'); // 印刷用文書では requestAnimationFrame を止めている
      onLayout(JSON.parse(await cdp.evaluate(PDF_LAYOUT)));
    }
    // 1920×1080px（20×11.25インチ）を1ページに。背景色・図の色もそのまま残す。
    const { data } = await cdp.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true, paperWidth: 20, paperHeight: 11.25, marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0 }, sessionId);
    return Buffer.from(data, 'base64');
  } finally {
    if (session) await session.close();
    if (server) await new Promise(resolve => server.close(resolve));
  }
}
