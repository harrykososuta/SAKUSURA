// 完了前の検証（Harness）。段階ごとに制限時間を持たせ、各段階の結果をその都度レポートへ書き足す。
// どこかで止まっても制限時間で打ち切り、止まった段階名と経過時間が reports/<slug>/harness.md に残る。
// 使い方: npm run harness -- --lecture <slug> [--production] [--silent] [--browser] [--pdf] [--motion]
import { spawn } from 'node:child_process';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ROOT, ensureLectureReports, argumentValue, writeJson, loadLecture } from './lib/project.mjs';
import { checkLecture } from './qa.mjs';

// 段階ごとの制限時間（秒）。超えたら子プロセスを止め、その段階を FAIL として理由を残す。
const LIMITS = { syntax: 300, tests: 300, lecture: 120, browser: 600, pdf: 300, motion: 300 };
const seconds = ms => Math.round(ms / 100) / 10;

// 子プロセスを1つ実行する。制限時間を超えたら止める。出力はそのまま流しつつ、末尾だけ控えておく（テスト件数の集計用）。
function run(args, { limit, capture = false } = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, args, { cwd: ROOT, stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit', windowsHide: true });
    let output = '', timedOut = false, done = false;
    const keep = chunk => { const text = chunk.toString(); output = (output + text).slice(-4000000); return text; };
    if (capture) { const echo = capture !== 'quiet'; child.stdout.on('data', chunk => { const text = keep(chunk); if (echo) process.stdout.write(text); }); child.stderr.on('data', chunk => { const text = keep(chunk); if (echo) process.stderr.write(text); }); }
    const timer = limit ? setTimeout(() => { timedOut = true; child.kill(); setTimeout(() => { if (!done) child.kill('SIGKILL'); }, 3000).unref(); }, limit * 1000) : null;
    const finish = passed => { if (done) return; done = true; clearTimeout(timer); resolve({ passed: passed && !timedOut, timedOut, output }); };
    child.on('error', error => { output += String(error.message); finish(false); });
    child.on('exit', code => finish(code === 0));
  });
}
async function sources(directory) {
  const result = [];
  for (const entry of await readdir(join(ROOT, directory), { withFileTypes: true })) {
    const name = `${directory}/${entry.name}`;
    if (entry.isDirectory()) result.push(...await sources(name));
    else if (/\.(mjs|js)$/.test(entry.name)) result.push(name);
  }
  return result;
}
// 失敗した子プロセスの出力から、理由になる末尾のエラー行を拾う。
const failureOf = result => {
  if (result.passed) return result;
  const lines = result.output.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const errors = lines.filter(line => /ERROR|Error|エラー|FAIL|失敗|できません|ありません|一致しません|はみ出/.test(line) && !/^at /.test(line));
  return { ...result, detail: (errors.length ? errors.slice(-3) : lines.slice(-2)).join(' / ').slice(0, 600) };
};
// node --test の集計行（ℹ tests / pass / fail / skipped）を拾う。
const testCounts = output => Object.fromEntries(['tests', 'pass', 'fail', 'skipped', 'cancelled'].map(key => [key, Number(output.match(new RegExp(`(?:ℹ|#) ${key} (\\d+)`))?.[1] ?? NaN)]).filter(([, value]) => !Number.isNaN(value)));

const name = argumentValue(process.argv, '--lecture', 'demo');
const production = process.argv.includes('--production');
const silent = process.argv.includes('--silent'); // TTSなし（無音）で作る講義
const browser = process.argv.includes('--browser'), pdf = process.argv.includes('--pdf'), motion = process.argv.includes('--motion');
const steps = [];
let manualReview = ['ナレーションの誤読・声・音質を試聴', '図解と発話の意味が合うか確認', 'OBSのテスト録画で映像・音声・解像度を確認'];
let qa = null, shapeReview = [], reportDir, current = null, screenshotsReady = false;
const started = Date.now();

// 「見出しを通して読む」：現在のページ順で見出しを並べる。ブラウザ検査に成功した回だけ、各ページの画面PNGへのリンクを付ける。
// 手順・循環・時系列は途中の強調を再生で、比較・表・棒グラフは比較条件や数値を照合するため、ページ番号を別に示す（目視用・合否には含めない）。
const SEQUENCE_LAYOUTS = ['flow', 'steps', 'cycle', 'timeline'], COMPARE_LAYOUTS = ['compare', 'table', 'bars'];
function outlineSection() {
  if (!qa?.outline?.length) return '';
  const rows = qa.outline.map(item => `${item.page}. ${item.title}${screenshotsReady ? `（[画面](slide-${String(item.page).padStart(3, '0')}.png)）` : ''}`);
  const pages = layouts => qa.outline.filter(item => layouts.includes(item.layout)).map(item => item.page);
  const sequence = pages(SEQUENCE_LAYOUTS), compare = pages(COMPARE_LAYOUTS);
  const notes = [...(sequence.length ? [`- 再生で途中の強調を確認（手順・循環・時系列）: ${sequence.join(', ')}ページ`] : []), ...(compare.length ? [`- 比較条件・数値を照合（比較・表・棒グラフ）: ${compare.join(', ')}ページ`] : [])];
  return `## 見出しを通して読む\n\n${rows.join('\n')}\n\n${notes.length ? `${notes.join('\n')}\n\n` : ''}`;
}
// 途中経過も含めて harness.md / harness.json を書き直す（段階が終わるたびに呼ぶ）。
async function writeReport(final = false) {
  const passed = final && steps.every(step => step.passed);
  const report = { generatedAt: new Date().toISOString(), finished: final, passed, mode: production ? 'production' : 'preview', silent, elapsedSeconds: seconds(Date.now() - started), running: current, steps, qa, shapeReview, manualReview };
  await writeJson(join(reportDir, 'harness.json'), report);
  if (qa) await writeJson(join(reportDir, 'qa.json'), qa);
  const state = final ? (passed ? 'PASS' : 'FAIL') : '実行中';
  const stepLines = steps.map(step => `- ${step.passed ? 'PASS' : 'FAIL'}: ${step.name}（${step.seconds}秒）${step.detail ? ` — ${step.detail}` : ''}`);
  if (current) stepLines.push(`- 実行中: ${current.name}（${seconds(Date.now() - current.startedAt)}秒経過・制限${current.limit}秒）`);
  const qaPart = qa ? `音声 ${qa.audioReady}/${qa.slides}枚 / 総尺 ${qa.duration}秒 / 目標 ${qa.targetSeconds}秒\n\n${[...qa.errors.map(message => `- ERROR: ${message}`), ...qa.warnings.map(message => `- 要確認: ${message}`)].join('\n')}\n\n` : '';
  const shapes = shapeReview.length ? `## 追加した図形・文字の確認\n\n${shapeReview.map(message => `- ${message}`).join('\n')}\n\n` : '';
  await writeFile(join(reportDir, 'harness.md'), `# Harness ${state} (${report.mode}${silent ? '・無音' : ''})\n\n講義: ${qa?.title ?? name}\n\n${stepLines.join('\n')}\n\n${qaPart}${shapes}${outlineSection()}## 人が確認する項目\n\n${manualReview.map(message => `- ${message}`).join('\n')}\n`, 'utf8');
}
// 1段階を実行し、開始・終了・所要時間を標準出力とレポートへ逐次残す。
async function stage(label, limit, body) {
  current = { name: label, limit, startedAt: Date.now() };
  console.log(`\n▶ ${label}（制限${limit}秒）`);
  await writeReport();
  let result;
  try { result = await body(); }
  catch (error) { result = { passed: false, detail: error.message }; }
  const step = { name: label, passed: !!result.passed, seconds: seconds(Date.now() - current.startedAt), ...(result.timedOut ? { timedOut: true } : {}), ...(result.detail ? { detail: result.detail } : {}), ...(result.counts ? { counts: result.counts } : {}) };
  if (result.timedOut) step.detail = `制限時間 ${limit}秒を超えたため打ち切りました${step.detail ? `（${step.detail}）` : ''}`;
  steps.push(step); current = null;
  console.log(`${step.passed ? '✔' : '✖'} ${label}: ${step.passed ? 'PASS' : 'FAIL'}（${step.seconds}秒）${step.detail ? ` ${step.detail}` : ''}`);
  await writeReport();
  return step;
}

try {
  reportDir = await ensureLectureReports(name);
  await stage('JavaScript構文', LIMITS.syntax, async () => {
    // ファイル数が多く Google ドライブ上では1件ずつだと遅いため、8件ずつ並行して確かめる。
    const deadline = Date.now() + LIMITS.syntax * 1000, failed = [], queue = [...await sources('src'), ...await sources('tools'), ...await sources('tests')];
    let timedOut = false;
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (queue.length && !timedOut) {
        const file = queue.shift(), left = (deadline - Date.now()) / 1000;
        if (left <= 0) { timedOut = true; break; }
        const result = await run(['--check', file], { limit: left, capture: 'quiet' });
        if (result.timedOut) timedOut = true;
        else if (!result.passed) { failed.push(file); process.stderr.write(result.output); }
      }
    }));
    const detail = failed.length ? { detail: `構文エラー: ${failed.join(', ')}` } : {};
    return timedOut ? { passed: false, timedOut: true, ...detail } : { passed: !failed.length, ...detail };
  });
  // 回帰テストは npm test と同じ正規ランナー（見本講義の配置・片付けつき）で実行する。
  await stage('回帰テスト', LIMITS.tests, async () => {
    // 数百行の結果は画面に流さず reports/<slug>/tests.log へ残し、画面には失敗したテストと集計だけを出す。
    const result = await run(['tools/run-tests.mjs'], { limit: LIMITS.tests, capture: 'quiet' });
    await writeFile(join(reportDir, 'tests.log'), result.output, 'utf8');
    const lines = result.output.split(/\r?\n/), failing = lines.findIndex(line => /failing tests:/.test(line));
    const summary = lines.filter(line => /^(ℹ|#) (tests|pass|fail|skipped|cancelled|duration_ms) /.test(line));
    const failures = failing >= 0 ? lines.slice(failing, failing + 80).filter(line => !/^\s+at /.test(line) && !/^(ℹ|#) /.test(line)) : [];
    console.log([...failures, ...summary, `全文: reports/${name}/tests.log`].join('\n'));
    const counts = testCounts(result.output);
    return { ...result, counts, ...(Object.keys(counts).length ? { detail: `${counts.pass ?? '?'} pass / ${counts.fail ?? '?'} fail / ${counts.skipped ?? 0} skip` } : {}) };
  });
  await stage('講義・音声・cue・総尺', LIMITS.lecture, async () => {
    qa = await Promise.race([checkLecture(name, { production, silent }), new Promise((_, reject) => setTimeout(() => reject(new Error(`制限時間 ${LIMITS.lecture}秒を超えました`)), LIMITS.lecture * 1000).unref())]);
    // 足した図形・文字は人が判断する項目として、独立した節で知らせる（Claudeが完了報告で確認を取る）。
    shapeReview = [...qa.shapes.unread.map(item => `${item.page}枚目「${item.text}」：ナレーションで読まれていません。読ませますか？`), ...qa.shapes.untimed.map(item => `${item.page}枚目 ${item.name}：表示タイミングが未設定です（最初から表示）`)];
    return { passed: qa.passed };
  });
  // 出現の型の検査。対象の講義だけ実行し、人が見る項目も足す（検査がない環境では飛ばす）。
  let lecture = null; try { lecture = await loadLecture(name); } catch { /* 講義QAの段階で理由が出る */ }
  if (browser) {
    const result = await stage('ブラウザ操作・表示', LIMITS.browser, async () => failureOf(await run(['tools/browser-qa.mjs', '--lecture', name], { limit: LIMITS.browser, capture: true })));
    screenshotsReady = result.passed;
  }
  if (pdf) await stage('PDF書き出し・ページ数・はみ出し', LIMITS.pdf, async () => failureOf(await run(['tools/pdf-qa.mjs', '--lecture', name], { limit: LIMITS.pdf, capture: true })));
  if (motion) await stage('モーション（動きの種類・巻き戻し）', LIMITS.motion, async () => failureOf(await run(['tools/motion-qa.mjs'], { limit: LIMITS.motion, capture: true })));
  await writeReport(true);
  const passed = steps.every(step => step.passed);
  console.log(`\nHarness ${passed ? 'PASS' : 'FAIL'} (${production ? 'production' : 'preview'}${silent ? '・無音' : ''}) / reports/${name}/harness.md / ${seconds(Date.now() - started)}秒`);
  for (const message of qa?.errors ?? []) console.log(`ERROR: ${message}`);
  for (const message of qa?.warnings ?? []) console.log(`要確認: ${message}`);
  if (shapeReview.length) console.log(`\n追加した図形・文字の確認（${shapeReview.length}件）:\n${shapeReview.map(message => `- ${message}`).join('\n')}`);
  if (!passed) process.exitCode = 1;
} catch (error) {
  console.error(error.message); process.exitCode = 1;
  if (reportDir) { if (current) { steps.push({ name: current.name, passed: false, seconds: seconds(Date.now() - current.startedAt), detail: error.message }); current = null; } await writeReport(true).catch(() => {}); }
}
// 段階の子プロセスやタイマーが残っても、Harness 自体は必ず終わる。
setTimeout(() => process.exit(), 1000);
