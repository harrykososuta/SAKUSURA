import { describeVideo, publicationProblems } from './publication.js';

const $ = id => document.getElementById(id);
const fields = ['number', 'title', 'subtitle', 'series', 'intro', 'points', 'tags'];

export function initPublication({ current, save, saveError }) {
  const dialog = $('publication-dialog'), form = $('publication-form'), picker = $('publication-video');
  const preview = $('publication-preview'), status = $('publication-status'), refresh = $('publication-refresh');
  const buttons = ['publication-copy-title', 'publication-copy-text', 'publication-save'].map($);
  let videos = [], url, pending = false, version = 0, description;
  const inputValues = () => Object.fromEntries(fields.map(key => [key, form.elements.namedItem(key).value]));
  const selected = () => videos.find(video => video.file === picker.value);
  const notify = (message, error = false) => { status.textContent = message; status.dataset.tone = error ? 'error' : ''; };

  function updatePreview() {
    const video = selected();
    description = video ? describeVideo(video, inputValues()) : null;
    preview.value = description?.text ?? '';
    $('publication-content').hidden = !video;
    for (const button of buttons) button.disabled = pending || current().dirty || !video;
    for (const key of fields) form.elements.namedItem(key).disabled = pending;
    picker.disabled = pending || !videos.length;
  }

  function selectVideo(savedInputs) {
    const video = selected();
    if (video) for (const [key, value] of Object.entries(savedInputs ?? video.form)) form.elements.namedItem(key).value = value;
    updatePreview();
  }

  async function loadVideos(preserve = false) {
    const id = ++version;
    const file = preserve ? picker.value : '', inputs = preserve ? inputValues() : null;
    pending = true;
    notify('書き出した動画を確認しています…');
    updatePreview();
    try {
      const response = await fetch(url, { cache: 'no-store' });
      const data = await response.json();
      if (id !== version) return;
      if (!response.ok) throw new Error(data.error || '書き出した動画を読み込めません。');
      videos = data.videos;
      picker.replaceChildren(...videos.map(video => new Option(`${video.file}（${video.silent ? '無音' : '音声付き'}・${Math.round(video.seconds)}秒）`, video.file)));
      if (videos.some(video => video.file === file)) picker.value = file;
      selectVideo(file && file === picker.value ? inputs : null);
      const dirty = current().dirty;
      refresh.hidden = !dirty;
      notify(dirty ? '講義を保存すると、概要欄に載せる出典が更新されます。'
        : videos.length ? '' : 'チャプター情報のある動画がありません。再生画面の「書き出し」からMP4を書き出すと選べます。');
    } catch (error) {
      if (id === version) notify(error.message, true);
    } finally {
      if (id === version) { pending = false; updatePreview(); }
    }
  }

  function open() {
    const state = current();
    if (!state.name || state.busy || dialog.open) return;
    url = `/api/lecture/publication?name=${encodeURIComponent(state.name)}`;
    videos = [];
    picker.replaceChildren();
    refresh.hidden = true;
    dialog.showModal();
    void loadVideos();
  }

  $('publication-open').addEventListener('click', open);
  $('publication-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { version++; pending = false; });
  picker.addEventListener('change', () => { selectVideo(); notify(''); });
  for (const key of fields) form.elements.namedItem(key).addEventListener('input', updatePreview);
  refresh.addEventListener('click', async () => {
    refresh.disabled = true;
    try {
      if (await save()) await loadVideos(true);
      else notify(saveError() || '講義を保存できませんでした。', true);
    } finally { refresh.disabled = false; }
  });

  for (const [id, key] of [['publication-copy-title', 'title'], ['publication-copy-text', 'text']]) $(id).addEventListener('click', async () => {
    const errors = publicationProblems(inputValues());
    if (errors.length) { notify(errors.join('\n'), true); return; }
    try {
      await navigator.clipboard.writeText(description[key]);
      notify(key === 'title' ? 'タイトルをコピーしました。' : '概要欄をコピーしました。');
    } catch {
      preview.focus();
      preview.setSelectionRange(0, key === 'title' ? description.title.length : preview.value.length);
      notify('選んだ範囲を Ctrl+C でコピーできます。');
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (pending || current().dirty || !selected()) return;
    const values = inputValues(), errors = publicationProblems(values);
    if (errors.length) { notify(errors.join('\n'), true); return; }
    const id = version;
    pending = true;
    updatePreview();
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Editor': '1' },
        body: JSON.stringify({ video: picker.value, fields: values }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '概要欄を保存できません。');
      if (id === version) notify(`${data.file} に保存しました。`);
    } catch (error) {
      if (id === version) notify(error.message, true);
    } finally {
      if (id === version) { pending = false; updatePreview(); }
    }
  });
  return { open };
}
