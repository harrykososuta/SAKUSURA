// 講義PDFの検査：実際に PDF を書き出し、ページ数がスライド枚数と一致するか・印刷レイアウトで文字がはみ出していないかを確かめる。
// ブラウザでは収まっていても、PDF 側でだけ下端が切れることがあるため（Harness の --pdf で実行）。
// 使い方: node tools/pdf-qa.mjs --lecture <slug>  → 検査用PDFを reports/<slug>/pdf-qa.pdf に、結果を pdf-qa.json に残す（exports/ の配布用PDFは上書きしない）。
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { argumentValue, loadLecture, ensureLectureReports, writeJson } from './lib/project.mjs';
import { exportPdf, pdfPageCount } from './lib/pdf.mjs';

const name = argumentValue(process.argv, '--lecture', 'demo');
const report = { name, passed: false, generatedAt: new Date().toISOString(), pages: 0, slides: 0, overflow: [] };
try {
  const lecture = await loadLecture(name);
  report.slides = lecture.slides.length;
  const pdf = await exportPdf(name, { onLayout: overflow => { report.overflow = overflow; } });
  await writeFile(join(await ensureLectureReports(name), 'pdf-qa.pdf'), pdf);
  report.pages = pdfPageCount(pdf);
  const errors = [];
  if (report.pages !== report.slides) errors.push(`PDFのページ数 ${report.pages} がスライド枚数 ${report.slides} と一致しません`);
  for (const item of report.overflow) errors.push(`PDF ${item.page}ページ: ${item.issues.join(' / ')}`);
  report.errors = errors;
  report.passed = !errors.length;
  for (const message of errors) console.error(`ERROR: ${message}`);
  console.log(`PDF QA ${report.passed ? 'PASS' : 'FAIL'} / ${report.pages}ページ / reports/${name}/pdf-qa.pdf`);
  if (!report.passed) process.exitCode = 1;
} catch (error) { report.error = error.message; console.error(error.message); process.exitCode = 1; }
finally { await writeJson(join(await ensureLectureReports(name), 'pdf-qa.json'), report).catch(() => {}); }
