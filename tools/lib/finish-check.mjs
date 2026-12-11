import { checkLecture } from '../qa.mjs';
import { launchBrowser, until } from './browser.mjs';
import { inspectSlideLayout } from './slide-layout-qa.mjs';

export async function finishCheck(name, { base, lecture, revision, silent }) {
  const { issues, duration, targetSeconds, audioReady } = await checkLecture(name, { lecture, production: true, silent });
  let session, checkedPages = 0;
  try {
    session = await launchBrowser();
    const { cdp, sessionId } = session;
    await cdp.send('Page.navigate', { url: `${base}/?lecture=${encodeURIComponent(name)}&record=1` }, sessionId);
    await until(() => cdp.evaluate('!!window.slideStudio?.player'), '検査用の再生画面を開けませんでした。');
    if (await cdp.evaluate('slideStudio.payload.revision') !== revision) throw new Error('検査中に講義の版が変わりました。再読み込みしてから実行してください。');
    await cdp.evaluate(`(() => {
      const style = document.createElement('style');
      style.textContent = '.reveal{transition:none!important}';
      document.head.append(style);
      slideStudio.frames = true;
      slideStudio.player.preview = ${silent};
    })()`);
    const deadline = Date.now() + 120000;
    for (const [index, slide] of lecture.slides.entries()) {
      if (Date.now() > deadline) throw new Error('表示チェックの制限時間を超えました。');
      await cdp.evaluate(`slideStudio.player.load(${index}); slideStudio.player.seek(slideStudio.player.duration); document.fonts.ready.then(() => true)`);
      await until(() => cdp.evaluate("[...document.querySelectorAll('#slide-content img')].every(img => img.complete)"), '画像の読み込みに時間がかかっています。', 6000)
        .catch(error => issues.push({ severity: 'error', slideId: slide.id, message: error.message }));
      const broken = await cdp.evaluate("[...document.querySelectorAll('#slide-content img')].filter(img => img.complete && !img.naturalWidth).map(img => ({ alt: img.alt || '画像', elementKey: img.closest('[data-element]')?.dataset.element }))");
      for (const { alt, elementKey } of broken) issues.push({ severity: 'error', slideId: slide.id, elementKey, message: `読み込めない画像があります（${alt}）` });
      const { layoutIssues, designIssues } = await inspectSlideLayout(cdp);
      for (const { message, elementKey } of layoutIssues) issues.push({
        severity: 'error', slideId: slide.id, elementKey,
        message: message === '見出しと本文が重なっています' ? message : `見出し・本文のはみ出しを確認してください。${message ? ` ${message}` : ''}`,
      });
      for (const issue of designIssues) issues.push({ severity: 'error', slideId: slide.id, ...issue });
      checkedPages++;
    }
  } catch (error) {
    issues.push({ severity: 'error', slideId: null, message: `表示チェックを完了できませんでした。 ${error.message}` });
  } finally {
    await session?.close();
  }
  return { name, revision, silent, issues, duration, targetSeconds, audioReady, checkedPages, pages: lecture.slides.length };
}
