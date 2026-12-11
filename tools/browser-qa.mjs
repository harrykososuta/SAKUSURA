// インストール済みChrome/EdgeをCDPで操作。外部npm依存なし。
import { readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createStudioServer } from './server.mjs';
import { ensureLectureReports, reportRoot, argumentValue, writeJson, lectureRoot } from './lib/project.mjs';
import { revisionOf } from './lib/editor-store.mjs';
import { launchBrowser, until, sleep } from './lib/browser.mjs';
import { inspectSlideLayout } from './lib/slide-layout-qa.mjs';

let session, server, cdp;
const checks = [];
const name = argumentValue(process.argv, '--lecture', 'demo');
const report = { name, passed: false, generatedAt: new Date().toISOString(), checks, screenshots: [] };
const reportDir = reportRoot(name);
try {
  await ensureLectureReports(name);
  // この講義の古い画面PNGを消してから撮り直す（枚数が減ったときに古い画像が残らないように）。
  for (const file of await readdir(reportDir)) if (/^slide-\d+\.png$/.test(file)) await rm(join(reportDir, file));
  session = await launchBrowser();
  cdp = session.cdp;
  const { sessionId } = session;
  server = await createStudioServer({ port: 0 });
  const base = `http://127.0.0.1:${server.address().port}`;
  await cdp.send('Page.navigate', { url: `${base}/?lecture=${encodeURIComponent(name)}` }, sessionId);
  await until(() => cdp.evaluate('!!window.slideStudio?.player'), 'プレイヤーを読み込めません');
  // 同一性チェック：プレイヤーが別の講義・古い版を読み込んだまま PASS しないよう、ディスク上の lecture.json と照合する。
  const raw = await readFile(join(lectureRoot(name), 'lecture.json'));
  const disk = JSON.parse(raw.toString('utf8').replace(/^﻿/, ''));
  const expected = { name, title: disk.title, slides: disk.slides.length, revision: revisionOf(raw) };
  const loaded = JSON.parse(await cdp.evaluate(`JSON.stringify({ name: new URLSearchParams(location.search).get('lecture'), title: slideStudio.payload?.lecture?.title, slides: slideStudio.player.lecture.slides.length, revision: slideStudio.payload?.revision })`));
  const mismatch = Object.keys(expected).filter(key => loaded[key] !== expected[key]);
  if (mismatch.length) throw new Error(`読み込まれた講義が対象と一致しません（${mismatch.map(key => `${key}: 期待 ${JSON.stringify(expected[key])} / 実際 ${JSON.stringify(loaded[key])}`).join('、')}）`);
  checks.push(`講義の読み込み・同一性（${expected.slides}枚・版 ${expected.revision.slice(0, 12)}）`);
  // 通常再生は固定の中央幅にせず、ウィンドウ全体を作業領域にする。
  for (const [width,height] of [[1918,811],[1440,900],[1147,802],[1366,600],[2560,1080]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor:1, mobile:false }, sessionId);
    await until(() => cdp.evaluate(`(()=>{const canvas=document.querySelector('.player-canvas'),c=canvas.getBoundingClientRect(),s=document.getElementById('stage-shell').getBoundingClientRect(),stage=document.getElementById('stage').getBoundingClientRect(),controls=document.querySelector('.player-controls').getBoundingClientRect(),side=document.querySelector('.player-side').getBoundingClientRect();return document.documentElement.scrollWidth<=innerWidth&&document.documentElement.scrollHeight<=innerHeight+1&&c.left<24&&side.right>innerWidth-24&&controls.bottom<=innerHeight&&s.width>0&&Math.abs(s.width/s.height-16/9)<.002&&s.left>=c.left-1&&s.right<=c.right+1&&s.top>=c.top-1&&s.bottom<=c.bottom+1&&Math.abs(s.width-Math.min(canvas.clientWidth,canvas.clientHeight*16/9))<1&&Math.abs(stage.width-s.width)<1})()`), `通常再生が画面に収まりません (${width}×${height})`);
    const file = `player-${width}x${height}.png`;
    const shot = await cdp.send('Page.captureScreenshot', { format:'png' }, sessionId);
    await writeFile(join(reportDir,file),Buffer.from(shot.data,'base64'));
    report.screenshots.push(`reports/${name}/${file}`);
  }
  for (const width of [820,390,320]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height:900, deviceScaleFactor:1, mobile:false }, sessionId);
    await until(() => cdp.evaluate('document.documentElement.scrollWidth<=innerWidth'), `通常再生が横にはみ出しています (${width}px)`);
  }
  await cdp.send('Emulation.setDeviceMetricsOverride', { width:1920,height:1080,deviceScaleFactor:1,mobile:false },sessionId);
  checks.push('通常再生の幅を全体に広げ、実際の操作バーの高さに合わせて16:9で最大表示・5画面サイズと820/390/320px');
  const slideCount = await cdp.evaluate('slideStudio.player.lecture.slides.length');
  const hasAudio = await cdp.evaluate('Object.values(slideStudio.payload.audio).every(item => item.ready)');
  if (!hasAudio) {
    await cdp.evaluate("document.getElementById('preview').checked=true;document.getElementById('preview').dispatchEvent(new Event('change'))");
    await until(() => cdp.evaluate('!!slideStudio.player?.preview'), '無音リハーサルへ切り替えられません');
  }
  await cdp.evaluate("document.getElementById('play').click()");
  await until(() => cdp.evaluate("slideStudio.player.state==='playing' && slideStudio.player.time > 0.15"), '再生位置が進みません');
  await cdp.evaluate('slideStudio.player.pause()');
  const before = await cdp.evaluate('slideStudio.player.time'); await sleep(220);
  const after = await cdp.evaluate('slideStudio.player.time');
  if (Math.abs(before - after) > .02) throw new Error('停止中に再生位置が進みました');
  checks.push(hasAudio ? '実WAVの再生・一時停止' : '無音リハーサルの再生・一時停止');
  await cdp.evaluate('slideStudio.player.seek(0);slideStudio.player.play()');
  await until(() => cdp.evaluate('slideStudio.player.time > 0.15'), '再開できません');
  checks.push('再開・シーク');
  await cdp.evaluate('slideStudio.player.pause();slideStudio.player.load(0)');
  // ユーザーが押す「全画面」ボタンから検証する。録画モードへの直接切り替えだけで済ませない。
  await cdp.evaluate("document.getElementById('fullscreen').focus();document.getElementById('fullscreen').click()", true);
  await until(() => cdp.evaluate("!!document.fullscreenElement && document.body.classList.contains('recording')"), '全画面プレゼンを開始できません');
  await sleep(350);
  const hidden = await cdp.evaluate("[...document.querySelectorAll('[data-ui]')].every(el=>getComputedStyle(el).display==='none') && getComputedStyle(document.body).cursor==='none'");
  if (!hidden) throw new Error('録画モードで操作画面またはカーソルが残っています');
  const bounds = await cdp.evaluate('JSON.stringify(document.getElementById("stage").getBoundingClientRect().toJSON())');
  const rectangle = JSON.parse(bounds);
  if (Math.abs(rectangle.width - 1920) > 1 || Math.abs(rectangle.height - 1080) > 1) throw new Error('録画画面が1920×1080ではありません');
  checks.push('録画モード・1920×1080・UI非表示');
  if (!await cdp.evaluate("document.activeElement.id==='stage-shell'")) throw new Error('全画面ボタンにフォーカスが残っています');
  // 縦横比・DPI・全画面切り替えにかかわらず、16:9を中央に最大表示する。
  for (const [width, height, deviceScaleFactor] of [[1440, 900, 1], [2560, 1080, 1], [1280, 720, 1.5], [1920, 1080, 1]]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false }, sessionId);
    await sleep(200);
    const geometry = await cdp.evaluate(`(() => {
      const r=document.getElementById('stage').getBoundingClientRect();
      const s=document.getElementById('stage-shell').getBoundingClientRect();
      return {width:r.width,height:r.height,x:r.x,y:r.y,shellWidth:s.width,shellHeight:s.height,vw:innerWidth,vh:innerHeight};
    })()`);
    const scale = Math.min(geometry.vw / 1920, geometry.vh / 1080);
    if (Math.abs(geometry.width - 1920 * scale) > 1 || Math.abs(geometry.height - 1080 * scale) > 1 || Math.abs(geometry.x - (geometry.vw - geometry.width) / 2) > 1 || Math.abs(geometry.y - (geometry.vh - geometry.height) / 2) > 1 || Math.abs(geometry.shellWidth - geometry.width) > 1) throw new Error(`全画面のサイズ・中央配置が不正です (${width}×${height}, DPR ${deviceScaleFactor}): ${JSON.stringify(geometry)}`);
  }
  checks.push('全画面のリサイズ・16:10・横長画面・150% DPIで16:9を中央に最大表示');
  // 全画面中のカーソルとレーザーポインター：実際のマウス・キー入力で確認する。
  const moveMouse = (x, y) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, sessionId);
  const pressL = () => cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'l', code: 'KeyL', windowsVirtualKeyCode: 76 }, sessionId).then(() => cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'l', code: 'KeyL', windowsVirtualKeyCode: 76 }, sessionId));
  const cursorIs = value => cdp.evaluate(`getComputedStyle(document.getElementById('stage-shell')).cursor===${JSON.stringify(value)}`);
  const laserAt = (x, y) => cdp.evaluate(`(()=>{const d=document.getElementById('laser-pointer');if(d.hidden)return false;const r=d.getBoundingClientRect();return Math.abs(r.x+r.width/2-${x})<2&&Math.abs(r.y+r.height/2-${y})<2;})()`);
  await moveMouse(300, 300); await moveMouse(301, 300);
  if (!await cursorIs('none')) throw new Error('全画面でマウスのわずかな動きにカーソルが反応しました');
  await moveMouse(340, 340);
  await until(() => cursorIs('default'), '全画面でマウスを動かしてもカーソルが出ません');
  await until(() => cursorIs('none'), '全画面でマウスを止めてもカーソルが隠れません');
  await pressL();
  await until(() => laserAt(340, 340), 'Lでレーザーポインターが出ません');
  await moveMouse(500, 400);
  await until(() => laserAt(500, 400), 'レーザーポインターがマウスに追従しません');
  if (!await cursorIs('none')) throw new Error('レーザーポインター中にカーソルが残っています');
  if (await cdp.evaluate("document.elementFromPoint(500,400).id==='laser-pointer'")) throw new Error('レーザーポインターがスライドのクリックを遮っています');
  await pressL();
  if (!await cdp.evaluate("document.getElementById('laser-pointer').hidden")) throw new Error('Lでレーザーポインターを消せません');
  await cdp.evaluate('slideStudio.player.play()');
  await until(() => cdp.evaluate('slideStudio.player.active'), '全画面で再生を開始できません');
  await moveMouse(600, 500);
  if (!await cursorIs('none')) throw new Error('音声付き再生中にカーソルが出ました（収録に映ります）');
  await pressL();
  await until(() => laserAt(600, 500), '音声付き再生中にレーザーポインターを使えません');
  await pressL();
  await cdp.evaluate('slideStudio.player.pause();slideStudio.player.load(0)');
  checks.push('全画面のカーソル自動表示・自動非表示・Lのレーザーポインター・音声付き再生中はカーソル非表示');
  // スケッチと拡大：実際のドラッグ・キー・ホイールで確認する。
  const pressKey = (key, code, virtualKey, modifiers = 0) => cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: virtualKey, modifiers }, sessionId).then(() => cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: virtualKey, modifiers }, sessionId));
  const dragMouse = async (from, to) => {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from[0], y: from[1] }, sessionId);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from[0], y: from[1], button: 'left', buttons: 1, clickCount: 1 }, sessionId);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: to[0], y: to[1], button: 'left', buttons: 1 }, sessionId);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to[0], y: to[1], button: 'left', buttons: 0, clickCount: 1 }, sessionId);
    await sleep(60);
  };
  const strokeCount = () => cdp.evaluate("document.querySelectorAll('#sketch-layer path').length");
  const stageWidth = () => cdp.evaluate("document.getElementById('stage').getBoundingClientRect().width");
  const playerPlace = () => cdp.evaluate("slideStudio.player.index+':'+slideStudio.player.time");
  await cdp.evaluate('slideStudio.player.load(0)');
  const placeBefore = await playerPlace();
  await pressKey('p', 'KeyP', 80);
  if (!await cursorIs('crosshair')) throw new Error('Pでペンのカーソルになりません');
  await dragMouse([400, 400], [800, 600]);
  if (await strokeCount() !== 1) throw new Error('ドラッグで線を描けません');
  if (await playerPlace() !== placeBefore) throw new Error('ペン中のドラッグでスライドが進みました');
  const stroke = await cdp.evaluate("document.querySelector('#sketch-layer path').getAttribute('d')");
  if (stroke !== 'M400 400L800 600') throw new Error(`線の座標がマウスとずれています: ${stroke}`);
  await pressKey('z', 'KeyZ', 90, 2);
  if (await strokeCount() !== 0) throw new Error('Ctrl+Zで線を戻せません');
  await dragMouse([400, 400], [800, 600]);
  if (slideCount > 1) {
    await cdp.evaluate('slideStudio.player.load(1)');
    await until(async () => await strokeCount() === 0, '別のスライドに線が残っています');
    await cdp.evaluate('slideStudio.player.load(0)');
    await until(async () => await strokeCount() === 1, 'スライドに戻ると線が消えています');
  }
  await pressKey('e', 'KeyE', 69);
  if (await strokeCount() !== 0) throw new Error('Eで線を全消去できません');
  await pressKey('p', 'KeyP', 80);
  if (!await cursorIs('none')) throw new Error('Pでペンを解除できません');
  checks.push('全画面のスケッチ：描画・座標・Ctrl+Z・E・スライドごとの保持・描画中はスライドを送らない');
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 480, y: 270 }, sessionId);
  await pressKey('z', 'KeyZ', 90);
  await until(async () => Math.abs(await stageWidth() - 3840) < 1, 'Zで拡大できません');
  const anchored = await cdp.evaluate("(()=>{const r=document.getElementById('stage').getBoundingClientRect();return Math.abs((480-r.left)/r.width-.25)<.001&&Math.abs((270-r.top)/r.height-.25)<.001})()");
  if (!anchored) throw new Error('マウスの位置を中心に拡大していません');
  const leftBefore = await cdp.evaluate("document.getElementById('stage').getBoundingClientRect().left");
  const placeZoomed = await playerPlace();
  await dragMouse([700, 500], [800, 500]);
  const leftAfter = await cdp.evaluate("document.getElementById('stage').getBoundingClientRect().left");
  if (Math.abs(leftAfter - leftBefore - 100) > 1) throw new Error('拡大中のドラッグで移動できません');
  if (await playerPlace() !== placeZoomed) throw new Error('拡大中のドラッグでスライドが進みました');
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 800, y: 500, deltaX: 0, deltaY: -200 }, sessionId);
  await until(async () => await stageWidth() > 3900, 'ホイールで拡大できません');
  await pressKey('z', 'KeyZ', 90);
  await until(async () => Math.abs(await stageWidth() - 1920) < 1, 'Zで拡大を解除できません');
  await sleep(260);
  await pressKey('z', 'KeyZ', 90);
  await until(async () => await stageWidth() > 3800, '再度拡大できません');
  await cdp.evaluate(`slideStudio.player.load(${slideCount > 1 ? 1 : 0})`);
  if (slideCount > 1) await until(async () => Math.abs(await stageWidth() - 1920) < 1, 'スライドを移っても拡大が解除されません');
  else await pressKey('z', 'KeyZ', 90);
  await cdp.evaluate('slideStudio.player.load(0)');
  checks.push('全画面の拡大：Z・マウス位置中心・ドラッグ移動・ホイール・スライド移動で解除');
  // 操作バー：実際のマウス操作で、表示・自動非表示・各ボタンを確認する。
  const barShown = () => cdp.evaluate("document.getElementById('presentation-bar').classList.contains('is-shown')");
  const barButton = command => cdp.evaluate(`(()=>{const r=document.querySelector('#presentation-bar [data-command=${command}]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  const barPressed = command => cdp.evaluate(`document.querySelector('#presentation-bar [data-command=${command}]').getAttribute('aria-pressed')==='true'`);
  const clickBar = async command => {
    const { x, y } = await barButton(command);
    await moveMouse(x, y);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 }, sessionId);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 }, sessionId);
    await sleep(60);
  };
  await until(async () => !await barShown(), '操作バーが自動で隠れません');
  await moveMouse(900, 600);
  if (!await barShown()) throw new Error('マウスを動かしても操作バーが出ません');
  const { x: hoverX, y: hoverY } = await barButton('pen');
  await moveMouse(hoverX, hoverY); await sleep(2700);
  if (!await barShown()) throw new Error('操作バーの上にマウスがあるのに隠れました');
  await moveMouse(900, 600);
  const placeBar = await playerPlace();
  await clickBar('pen');
  if (await playerPlace() !== placeBar) throw new Error('操作バーのクリックでスライドが進みました');
  if (!await barPressed('pen') || !await cursorIs('crosshair')) throw new Error('操作バーからペンを選べません');
  await clickBar('laser');
  if (await barPressed('pen') || !await barPressed('laser')) throw new Error('操作バーでペンとレーザーを切り替えられません');
  await clickBar('laser');
  await clickBar('zoom');
  await until(async () => Math.abs(await stageWidth() - 3840) < 1, '操作バーから拡大できません');
  const centered = await cdp.evaluate("(()=>{const r=document.getElementById('stage').getBoundingClientRect();return Math.abs(r.left+960)<1&&Math.abs(r.top+540)<1})()");
  if (!centered || !await barPressed('zoom')) throw new Error('操作バーの拡大が画面中央になっていません');
  await clickBar('zoom');
  await until(async () => Math.abs(await stageWidth() - 1920) < 1, '操作バーから拡大を解除できません');
  await clickBar('next');
  if (await playerPlace() === placeBar) throw new Error('操作バーの「次へ」で進みません');
  await clickBar('prev');
  await clickBar('play');
  await until(() => cdp.evaluate('slideStudio.player.active'), '操作バーから再生できません');
  await moveMouse(1000, 700);
  if (await barShown()) throw new Error('音声付き再生中に操作バーが出ました（収録に映ります）');
  await cdp.evaluate('slideStudio.player.pause();slideStudio.player.load(0)');
  await until(() => cursorIs('none'), '再生前のカーソルが隠れません');
  checks.push('全画面の操作バー：表示・自動非表示・送り・ペン・レーザー・拡大・再生・音声付き再生中は非表示');
  // ペンの色：数字キーと操作バーの色ボタンで切り替え、線ごとに色が残ることを確認する。
  const lastStrokeColor = () => cdp.evaluate("document.querySelector('#sketch-layer path:last-child').getAttribute('stroke')");
  const swatchesVisible = () => cdp.evaluate("document.querySelector('#presentation-bar [data-color=red]').getBoundingClientRect().width>0");
  await pressKey('p', 'KeyP', 80);
  await dragMouse([400, 300], [700, 300]);
  if (await lastStrokeColor() !== '#e5252a') throw new Error('ペンの最初の色が赤ではありません');
  await pressKey('2', 'Digit2', 50);
  await dragMouse([400, 400], [700, 400]);
  if (await lastStrokeColor() !== '#1f6fe5') throw new Error('数字キーでペンの色を変えられません');
  await moveMouse(900, 600);
  if (!await swatchesVisible()) throw new Error('ペン中に色のボタンが出ません');
  const greenSwatch = await cdp.evaluate("(()=>{const r=document.querySelector('#presentation-bar [data-color=green]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
  await moveMouse(greenSwatch.x, greenSwatch.y);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: greenSwatch.x, y: greenSwatch.y, button: 'left', buttons: 1, clickCount: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: greenSwatch.x, y: greenSwatch.y, button: 'left', buttons: 0, clickCount: 1 }, sessionId);
  await dragMouse([400, 500], [700, 500]);
  if (await lastStrokeColor() !== '#12a150') throw new Error('操作バーからペンの色を変えられません');
  const strokeColors = await cdp.evaluate("[...document.querySelectorAll('#sketch-layer path')].map(p=>p.getAttribute('stroke')).join()");
  if (strokeColors !== '#e5252a,#1f6fe5,#12a150') throw new Error(`線ごとの色が保たれていません: ${strokeColors}`);
  await pressKey('1', 'Digit1', 49);
  await pressKey('e', 'KeyE', 69);
  await pressKey('p', 'KeyP', 80);
  await moveMouse(900, 600);
  if (await swatchesVisible()) throw new Error('ペンを切っても色のボタンが残っています');
  checks.push('ペンの色：数字キー・操作バー・線ごとの色の保持');
  // スライド一覧：実際のマウス・キー操作で、開く・縮小表示・移動・閉じるを確認する。
  const overviewOpen = () => cdp.evaluate("document.getElementById('slide-overview').open");
  await clickBar('overview');
  await until(overviewOpen, '操作バーからスライド一覧を開けません');
  const overviewState = await cdp.evaluate(`(()=>{
    const items=[...document.querySelectorAll('.overview-item')];
    const thumb=items[0].querySelector('.overview-thumb'), box=thumb.getBoundingClientRect(), inner=thumb.shadowRoot.getElementById('stage').getBoundingClientRect();
    return {count:items.length,drawn:items.every(i=>i.querySelector('.overview-thumb').shadowRoot.getElementById('slide-content').childElementCount>0),fit:Math.abs(inner.width-box.width)<1&&Math.abs(inner.height-box.height)<1,current:items.findIndex(i=>i.getAttribute('aria-current')==='true'),scrollX:document.getElementById('slide-overview').scrollWidth<=innerWidth};
  })()`);
  if (overviewState.count !== slideCount || !overviewState.drawn) throw new Error(`スライド一覧の枚数・縮小表示が不正です: ${JSON.stringify(overviewState)}`);
  if (!overviewState.fit || !overviewState.scrollX) throw new Error(`スライド一覧の大きさが不正です: ${JSON.stringify(overviewState)}`);
  if (overviewState.current !== 0) throw new Error('スライド一覧で現在のスライドが示されていません');
  if (slideCount > 1) {
    await pressKey('ArrowRight', 'ArrowRight', 39);
    if (await cdp.evaluate("document.activeElement.dataset.index") !== '1') throw new Error('スライド一覧を矢印キーで移動できません');
  }
  await pressKey('g', 'KeyG', 71);
  await until(async () => !await overviewOpen(), 'Gでスライド一覧を閉じられません');
  if (!await cdp.evaluate("document.activeElement.id==='stage-shell'")) throw new Error('スライド一覧を閉じてもキー操作がスライドに戻りません');
  await pressKey('g', 'KeyG', 71);
  await until(overviewOpen, 'Gでスライド一覧を開けません');
  const lastItem = await cdp.evaluate(`(()=>{const e=document.querySelector('.overview-item[data-index="${slideCount - 1}"]');e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/3}})()`);
  await moveMouse(lastItem.x, lastItem.y);
  await sleep(250);
  if (await cdp.evaluate(`(()=>{const s=getComputedStyle(document.querySelector('.overview-item[data-index="${slideCount - 1}"]'));return s.backgroundColor!=='rgba(0, 0, 0, 0)'||s.color!=='rgb(255, 255, 255)'})()`)) throw new Error('スライド一覧でマウスを乗せると題名が読めなくなります');
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: lastItem.x, y: lastItem.y, button: 'left', buttons: 1, clickCount: 1 }, sessionId);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: lastItem.x, y: lastItem.y, button: 'left', buttons: 0, clickCount: 1 }, sessionId);
  await until(async () => !await overviewOpen(), 'スライド一覧で選んでも閉じません');
  if (!await cdp.evaluate(`slideStudio.player.index===${slideCount - 1}&&slideStudio.player.time<=slideStudio.player.settleTo&&slideStudio.player.state==='paused'`)) throw new Error('スライド一覧で選んだスライドへ移動できません');
  await cdp.evaluate('slideStudio.player.load(0);slideStudio.player.play()');
  await until(() => cdp.evaluate('slideStudio.player.active'), 'スライド一覧の確認で再生できません');
  await pressKey('g', 'KeyG', 71);
  await until(overviewOpen, '音声付き再生中にスライド一覧を開けません');
  if (await cdp.evaluate('slideStudio.player.active')) throw new Error('スライド一覧を開いても再生が止まりません');
  await pressKey('g', 'KeyG', 71);
  await until(async () => !await overviewOpen(), 'スライド一覧を閉じられません');
  await cdp.evaluate('slideStudio.player.presentSlide(0)');
  // 一覧をホイールでスクロールしても、裏のスライドを拡大しない。
  await pressKey('g', 'KeyG', 71);
  await until(overviewOpen, 'スライド一覧を開けません');
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 900, y: 500, deltaX: 0, deltaY: -300 }, sessionId);
  await sleep(150);
  await pressKey('g', 'KeyG', 71);
  await until(async () => !await overviewOpen(), 'スライド一覧を閉じられません');
  if (Math.abs(await stageWidth() - 1920) > 1) throw new Error('スライド一覧をホイールで操作すると、戻ったときに拡大されています');
  // 拡大中に一覧を開いたら、戻ったときは等倍にする（同じスライドを選んだときも）。
  await pressKey('z', 'KeyZ', 90);
  await until(async () => await stageWidth() > 3800, 'Zで拡大できません');
  await pressKey('g', 'KeyG', 71);
  await until(overviewOpen, '拡大中にスライド一覧を開けません');
  await pressKey('g', 'KeyG', 71);
  await until(async () => !await overviewOpen(), 'スライド一覧を閉じられません');
  await sleep(260);
  if (Math.abs(await stageWidth() - 1920) > 1) throw new Error('拡大中に一覧を開いて戻ると、拡大が残っています');
  await cdp.evaluate('slideStudio.player.load(0)');
  await until(async () => !await barShown() && await cursorIs('none'), '操作バー・カーソルが隠れません');
  checks.push('全画面のスライド一覧：開閉・縮小表示・矢印キー・選択で移動・再生中は一時停止・戻ったときは等倍');
  const ventSweepState = `({
    time: slideStudio.player.time,
    positions: [...document.querySelectorAll('#slide-content [data-vent-sweep] mask rect:nth-child(2)')]
      .map(rect => Number(rect.getAttribute('x')))
  })`;
  const pvloopTraceState = `({
    time: slideStudio.player.time,
    phases: [...document.querySelectorAll('#slide-content [data-pvloop-trace]')]
      .map(g => Number(g.getAttribute('data-phase')))
  })`;
  const p01TraceState = `({
    time: slideStudio.player.time,
    phases: [...document.querySelectorAll('#slide-content [data-p01-trace]')]
      .map(g => Number(g.getAttribute('data-phase')))
  })`;
  const lpvTraceState = `({
    time: slideStudio.player.time,
    phases: [...document.querySelectorAll('#slide-content [data-lpv-trace]')]
      .map(g => Number(g.getAttribute('data-phase')))
  })`;
  const cpapTraceState = `({
    time: slideStudio.player.time,
    phases: [...document.querySelectorAll('#slide-content [data-cpap-trace]')]
      .map(g => Number(g.getAttribute('data-phase')))
  })`;
  const asvTraceState = `({
    time: slideStudio.player.time,
    phases: [...document.querySelectorAll('#slide-content [data-asv-trace]')]
      .map(g => Number(g.getAttribute('data-phase')))
  })`;
  let ventPages = 0;
  let pvloopPages = 0;
  let p01Pages = 0;
  let lpvPages = 0;
  let cpapPages = 0;
  let asvPages = 0;
  for (let index = 0; index < slideCount; index++) {
    await cdp.evaluate(`slideStudio.player.load(${index});slideStudio.player.seek(slideStudio.player.duration - .01)`);
    if (await cdp.evaluate('!!slideStudio.player.slide.vent')) {
      await cdp.evaluate('slideStudio.player.pause()');
      const before = await cdp.evaluate(ventSweepState);
      if (!before.positions.length) throw new Error(`スライド${index + 1}: 人工カテゴリC器の波形がありません`);
      await until(async () => {
        const after = await cdp.evaluate(ventSweepState);
        return after.time === before.time && after.positions.length === before.positions.length
          && after.positions.every((x, i) => Math.abs(x - before.positions[i]) > .5);
      }, `スライド${index + 1}: 一時停止中に人工カテゴリC器の波形が進みません`);
      ventPages++;
    }
    if (await cdp.evaluate('!!slideStudio.player.slide.pvloop')) {
      await cdp.evaluate('slideStudio.player.pause()');
      const before = await cdp.evaluate(pvloopTraceState);
      if (!before.phases.length) throw new Error(`スライド${index + 1}: PVループのトレースがありません`);
      await until(async () => {
        const after = await cdp.evaluate(pvloopTraceState);
        return after.time === before.time && after.phases.length === before.phases.length
          && after.phases.every((p, i) => Math.abs(p - before.phases[i]) > .02);
      }, `スライド${index + 1}: 一時停止中にPVループの吸気→呼気アニメーションが進みません`);
      // スクリーンショット用に完成状態のループを描画して撮影する
      await cdp.evaluate('slideStudio.player.seek(slideStudio.player.duration)');
      pvloopPages++;
    }
    if (await cdp.evaluate('!!slideStudio.player.slide.p01')) {
      await cdp.evaluate('slideStudio.player.pause()');
      const before = await cdp.evaluate(p01TraceState);
      if (!before.phases.length) throw new Error(`スライド${index + 1}: P0.1図解のトレースがありません`);
      await until(async () => {
        const after = await cdp.evaluate(p01TraceState);
        return after.time === before.time && after.phases.length === before.phases.length
          && after.phases.every((p, i) => Math.abs(p - before.phases[i]) > .02);
      }, `スライド${index + 1}: 一時停止中にP0.1図解のアニメーションが進みません`);
      await cdp.evaluate('slideStudio.player.seek(slideStudio.player.duration)');
      p01Pages++;
    }
    if (await cdp.evaluate('!!slideStudio.player.slide.lpv')) {
      await cdp.evaluate('slideStudio.player.pause()');
      const before = await cdp.evaluate(lpvTraceState);
      if (!before.phases.length) throw new Error(`スライド${index + 1}: 肺保護戦略図解のトレースがありません`);
      await until(async () => {
        const after = await cdp.evaluate(lpvTraceState);
        return after.time === before.time && after.phases.length === before.phases.length
          && after.phases.every((p, i) => Math.abs(p - before.phases[i]) > .02);
      }, `スライド${index + 1}: 一時停止中に肺保護戦略図解のアニメーションが進みません`);
      await cdp.evaluate('slideStudio.player.seek(slideStudio.player.duration)');
      lpvPages++;
    }
    if (await cdp.evaluate('!!slideStudio.player.slide.cpap')) {
      await cdp.evaluate('slideStudio.player.pause()');
      const before = await cdp.evaluate(cpapTraceState);
      if (before.phases.length) {
        await until(async () => {
          const after = await cdp.evaluate(cpapTraceState);
          return after.time === before.time && after.phases.length === before.phases.length
            && after.phases.every((p, i) => Math.abs(p - before.phases[i]) > .02);
        }, `スライド${index + 1}: 一時停止中にCPAP波形アニメーションが進みません`);
        cpapPages++;
      } else {
        const hasSvg = await cdp.evaluate('!!document.querySelector("#slide-content .cpap-cover-panel svg, #slide-content .cpap-panel-side svg, #slide-content .cpap-panel-wide svg")');
        if (!hasSvg) throw new Error(`スライド${index + 1}: CPAP図解SVGが描画されていません`);
      }
      await cdp.evaluate('slideStudio.player.seek(slideStudio.player.duration)');
    }
    if (await cdp.evaluate('!!slideStudio.player.slide.asv')) {
      await cdp.evaluate('slideStudio.player.pause()');
      const before = await cdp.evaluate(asvTraceState);
      if (before.phases.length) {
        await until(async () => {
          const after = await cdp.evaluate(asvTraceState);
          return after.time === before.time && after.phases.length === before.phases.length
            && after.phases.every((p, i) => Math.abs(p - before.phases[i]) > .02);
        }, `スライド${index + 1}: 一時停止中にASV波形アニメーションが進みません`);
        asvPages++;
      } else {
        const hasSvg = await cdp.evaluate('!!document.querySelector("#slide-content .asv-panel-side svg, #slide-content .asv-panel-wide svg")');
        if (!hasSvg) throw new Error(`スライド${index + 1}: ASV図解SVGが描画されていません`);
      }
      await cdp.evaluate('slideStudio.player.seek(slideStudio.player.duration)');
    }
    await sleep(350);
    // 画像（とその上のラベル枠の大きさ）が確定してから検査・撮影する。
    await until(() => cdp.evaluate("[...document.querySelectorAll('#slide-content img')].every(img => img.complete && img.naturalWidth > 0)"), `スライド${index + 1}の画像を読み込めません`);
    await sleep(100);
    const { layoutIssues, designIssues } = await inspectSlideLayout(cdp);
    const layoutErrors = layoutIssues.map(issue => issue.message);
    const designErrors = [...new Set(designIssues.map(issue => issue.message))];
    if (layoutErrors.length) throw new Error(`スライド${index + 1}のはみ出し: ${layoutErrors.join(' / ')}`);
    if (designErrors.length) throw new Error(`スライド${index + 1}のデザイン規格: ${designErrors.join(' / ')}`);
    const file = `slide-${String(index + 1).padStart(3, '0')}.png`;
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
    await writeFile(join(reportDir, file), Buffer.from(shot.data, 'base64'));
    report.screenshots.push(`reports/${name}/${file}`);
  }
  checks.push(`全${slideCount}枚のはみ出し・重なり検査とスクリーンショット`);
  if (ventPages) checks.push(`人工カテゴリC器の波形${ventPages}枚：一時停止中も時間波形が進む`);
  if (pvloopPages) checks.push(`PVループ${pvloopPages}枚：一時停止中も吸気→呼気ループが進む`);
  if (p01Pages) checks.push(`P0.1図解${p01Pages}枚：一時停止中も波形・フローが進む`);
  if (lpvPages) checks.push(`肺保護戦略図解${lpvPages}枚：一時停止中も波形・フローが進む`);
  if (cpapPages) checks.push(`CPAP図解${cpapPages}枚：一時停止中も波形・フローが進む`);
  if (asvPages) checks.push(`ASV図解${asvPages}枚：一時停止中も波形・フローが進む`);
  // 実際のendedイベントによる自動送り。音声を消費せず末尾へシークする。
  await cdp.evaluate('slideStudio.player.load(0);slideStudio.player.play()');
  await until(() => cdp.evaluate("slideStudio.player.state==='playing'"), '自動送りテストの再生に失敗');
  await cdp.evaluate('slideStudio.player.seek(Math.max(0,slideStudio.player.duration-.2))');
  await until(() => cdp.evaluate(slideCount > 1 ? 'slideStudio.player.index===1' : "slideStudio.player.state==='ended'"), '音声終了後に自動送りしません');
  checks.push('音声終了時の自動送り');
  await cdp.evaluate('slideStudio.player.pause();slideStudio.player.load(slideStudio.player.lecture.slides.length-1);slideStudio.player.play()');
  await until(() => cdp.evaluate("slideStudio.player.state==='playing'"), '最終枚の再生に失敗');
  await cdp.evaluate('slideStudio.player.seek(Math.max(0,slideStudio.player.duration-.2))');
  await until(() => cdp.evaluate("slideStudio.player.state==='ended'"), '最終枚で終了しません');
  checks.push('最終枚で終了');
  await cdp.evaluate('slideStudio.player.pause()');
  await pressKey('p', 'KeyP', 80);
  await dragMouse([400, 400], [800, 600]);
  if (await strokeCount() !== 1) throw new Error('全画面を抜ける前の線を描けません');
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, sessionId);
  if (await cdp.evaluate("document.body.classList.contains('recording')")) throw new Error('Escで録画モードを解除できません');
  checks.push('Escによる録画モード解除');
  await until(() => cdp.evaluate('!document.fullscreenElement'), 'Escで全画面を解除できません');
  await until(async () => await strokeCount() === 0 && !await cdp.evaluate("document.body.classList.contains('pointer-pen')"), '全画面を抜けても線・ペンが残っています（収録に映ります）');
  checks.push('全画面を抜けると線とペンを消去');
  await cdp.evaluate("document.getElementById('fullscreen').click()", true);
  await until(() => cdp.evaluate('!!document.fullscreenElement'), '全画面に戻せません');
  await moveMouse(900, 600); await moveMouse(960, 640);
  await clickBar('exit');
  await until(() => cdp.evaluate("!document.fullscreenElement && !document.body.classList.contains('recording')"), '操作バーから全画面を終了できません');
  checks.push('操作バーから全画面を終了');
  const exceptions = cdp.events.filter(event => event.method === 'Runtime.exceptionThrown');
  if (exceptions.length) throw new Error(`ブラウザ内の例外が${exceptions.length}件あります`);
  report.passed = true;
} catch (error) { report.error = error.message; report.events = cdp?.events.slice(-10); report.diagnostics = session?.diagnostics ?? error.diagnostics; console.error(error.message); process.exitCode = 1; }
finally {
  if (session) { await session.close(); if (session.cleanupNote) report.cleanupNote = session.cleanupNote; }
  if (server) await new Promise(resolve => server.close(resolve));
  await ensureLectureReports(name); await writeJson(join(reportDir, 'browser-qa.json'), report);
  console.log(`Browser QA ${report.passed ? 'PASS' : 'FAIL'} / ${checks.length}項目 / reports/${name}/browser-qa.json`);
}
