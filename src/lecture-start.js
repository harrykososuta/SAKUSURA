import { LecturePlayer, cueState, plainText } from './core.js';

const $ = id => document.getElementById(id);
const endpoint = '/api/lecture-starters';

async function request(options) {
  const response = await fetch(endpoint, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || 'スタジオと通信できませんでした。');
  return data;
}

function showError(element, message = '') {
  element.textContent = message;
  element.hidden = !message;
}

export function setupLectureStart() {
  const formDialog = $('lecture-start-dialog');
  const exampleDialog = $('lecture-example-dialog');
  const title = $('lecture-start-name');
  const design = $('lecture-start-design');
  const submit = $('lecture-start-submit');
  const tryExample = $('try-example');
  const formError = $('lecture-start-error');
  const exampleError = $('lecture-example-error');
  const next = $('lecture-example-next');
  const previous = $('lecture-example-prev');
  const copy = $('lecture-example-copy');
  const counter = $('lecture-example-counter');
  const surface = $('lecture-example-stage');
  let options, exampleView, player, frame, kind, submitting = false;

  const loadOptions = () => options ??= request().catch(error => {
    options = null;
    throw error;
  });

  async function openForm(source) {
    kind = source;
    const copying = kind === 'example';
    tryExample.hidden = copying;
    $('lecture-start-title').textContent = copying ? '見本から新しい講義を作る' : '新しい講義';
    $('lecture-start-description').textContent = copying ? '見本の3枚をコピーします。' : '表紙1枚から始めます。';
    title.setCustomValidity('');
    title.value = '';
    title.placeholder = copying ? '例　私のミニレッスン' : '例　新人研修';
    design.replaceChildren();
    design.disabled = submit.disabled = true;
    showError(formError);
    if (formDialog.open) title.focus();
    else formDialog.showModal();
    try {
      const data = await loadOptions();
      if (!formDialog.open) return;
      design.replaceChildren(...data.designs.map(item => new Option(item.name, item.id)));
      if (copying && !title.value) {
        title.value = data.example.title;
        if (document.activeElement === title) title.select();
      }
      design.disabled = submit.disabled = false;
    } catch (error) {
      if (formDialog.open) showError(formError, error.message || 'デザインを読み込めませんでした。');
    }
  }

  $('start-lecture').addEventListener('click', () => void openForm('blank'));
  $('lecture-start-cancel').addEventListener('click', () => formDialog.close());
  formDialog.addEventListener('cancel', event => { if (submitting) event.preventDefault(); });
  title.addEventListener('input', () => title.setCustomValidity(''));
  $('lecture-start-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (submitting || submit.disabled) return;
    if (!title.value.trim()) {
      title.setCustomValidity('講義のタイトルを入力してください。');
      title.reportValidity();
      return;
    }
    submitting = true;
    submit.disabled = tryExample.disabled = $('lecture-start-cancel').disabled = true;
    submit.textContent = '作成中…';
    showError(formError);
    try {
      const result = await request({
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Studio-Editor': '1' },
        body: JSON.stringify({ kind, title: title.value, design: design.value }),
      });
      location.assign(`/editor?lecture=${encodeURIComponent(result.name)}&from=home-start`);
    } catch (error) {
      options = null;
      showError(formError, error.message || '講義を作成できませんでした。');
      submitting = false;
      submit.disabled = tryExample.disabled = $('lecture-start-cancel').disabled = false;
      submit.textContent = '作成して編集';
    }
  });

  async function prepareExample() {
    const [{ renderSlide }, { applyMotion, settleTime }] = await Promise.all([import('./slide-view.js'), import('./motion.js')]);
    const shadow = surface.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<link rel="stylesheet" href="/src/style.css">
      <section id="stage">
        <div class="slide-header"><span id="eyebrow"></span><strong id="brand"></strong></div>
        <div id="slide-content"></div>
        <footer class="slide-footer"><span id="lecture-title"></span><span id="slide-number"></span></footer>
      </section>`;
    const stage = shadow.getElementById('stage');
    const resize = () => { stage.style.transform = `scale(${surface.clientWidth / 1920})`; };
    new ResizeObserver(resize).observe(surface);
    resize();
    return { renderSlide, applyMotion, settleTime, stage };
  }

  function resetExample() {
    cancelAnimationFrame(frame);
    player?.dispose();
    player = null;
  }

  async function openExample() {
    resetExample();
    showError(exampleError);
    counter.textContent = '読み込み中…';
    $('lecture-example-reading').hidden = true;
    next.disabled = previous.disabled = copy.disabled = true;
    exampleDialog.showModal();
    try {
      const [{ example }, { renderSlide, applyMotion, settleTime, stage }] = await Promise.all([
        loadOptions(),
        exampleView ??= prepareExample().catch(error => { exampleView = null; throw error; }),
      ]);
      if (!exampleDialog.open || player) return;
      let drawnIndex = -1, readIndex = -1, readCount = -1;
      player = new LecturePlayer({
        lecture: example, audio: {}, media: new Audio(), preview: true,
        settle: (slide, at, duration) => settleTime(example, slide, at, duration),
        onChange: state => {
          if (drawnIndex !== state.index) {
            renderSlide(stage, example, state.index);
            drawnIndex = state.index;
            counter.textContent = `${state.index + 1} / ${example.slides.length}`;
          }
          const visible = cueState(state.slide.cues, state.time);
          for (const element of stage.querySelectorAll('[data-block]')) {
            element.classList.toggle('visible', visible.has(element.dataset.block));
          }
          if (readIndex !== state.index || readCount !== visible.size) {
            readIndex = state.index;
            readCount = visible.size;
            $('lecture-example-heading').textContent = plainText(state.slide.title);
            const points = state.slide.blocks.filter(item => visible.has(item.id)).map(item => {
              const point = document.createElement('li');
              point.textContent = [item.label, plainText(item.text)].filter(Boolean).join('　');
              return point;
            });
            $('lecture-example-points').replaceChildren(...points);
            $('lecture-example-points').hidden = !points.length;
          }
          applyMotion(stage, example, state.slide, state.time, state.duration);
          previous.disabled = state.index === 0 && !state.time;
          next.disabled = state.index === example.slides.length - 1 && !state.slide.cues.some(cue => cue.at > state.time);
        },
      });
      player.presentSlide(0);
      $('lecture-example-reading').hidden = false;
      copy.disabled = false;
      frame = requestAnimationFrame(tick);
    } catch (error) {
      if (!exampleDialog.open) return;
      counter.textContent = '';
      showError(exampleError, error.message || '見本を読み込めませんでした。');
    }
  }

  function tick(now) {
    player.tick(now);
    if (player.settleTo > player.time) frame = requestAnimationFrame(tick);
  }

  function step(direction) {
    if (!player) return;
    if (player.settleTo > player.time) player.seek(player.settleTo);
    player.step(direction);
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(tick);
  }

  tryExample.addEventListener('click', () => void openExample());
  next.addEventListener('click', () => step(1));
  previous.addEventListener('click', () => step(-1));
  exampleDialog.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'ArrowLeft' && !previous.disabled) step(-1);
    if (event.key === 'ArrowRight' && !next.disabled) step(1);
  });
  copy.addEventListener('click', () => {
    exampleDialog.close();
    void openForm('example');
  });
  $('lecture-example-close').addEventListener('click', () => exampleDialog.close());
  exampleDialog.addEventListener('close', () => {
    if (!exampleDialog.open) resetExample();
  });
}
