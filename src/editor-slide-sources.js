import { plainText } from './core.js';
import { SOURCE_LIMIT, sourceUrl, validateSlideSources } from './slide-sources.js';

const $ = id => document.getElementById(id);

export function initSlideSources({ current, commit }) {
  const dialog = $('slide-sources-dialog'), open = $('slide-sources-open');
  const rows = $('slide-sources-rows'), add = $('slide-source-add'), status = $('slide-sources-status');
  let slideId, name;

  function labelRows() {
    [...rows.children].forEach((row, index) => { row.querySelector('legend').textContent = `出典 ${index + 1}`; });
    add.disabled = rows.children.length >= SOURCE_LIMIT;
  }

  function append(source = {}) {
    const row = $('slide-source-template').content.firstElementChild.cloneNode(true);
    const inputs = Object.fromEntries([...row.querySelectorAll('[data-source]')].map(input => [input.dataset.source, input]));
    for (const key of ['title', 'locator', 'url']) inputs[key].value = source[key] ?? '';
    inputs.public.checked = source.public === true;
    const link = row.querySelector('[data-source-link]');
    const updateLink = () => {
      const url = sourceUrl(inputs.url.value.trim());
      link.hidden = !url;
      if (url) link.href = url;
      else link.removeAttribute('href');
    };
    inputs.url.addEventListener('input', updateLink);
    updateLink();
    row.querySelector('[data-source-remove]').addEventListener('click', () => { row.remove(); labelRows(); add.focus(); });
    rows.append(row);
    labelRows();
    return inputs.title;
  }

  open.addEventListener('click', () => {
    const state = current();
    if (state.busy || !state.slide) return;
    slideId = state.slide.id;
    name = state.name;
    $('slide-sources-page').textContent = `${state.index + 1}ページ　${plainText(state.slide.title)}`;
    rows.replaceChildren();
    status.textContent = '';
    const sources = state.slide.sources ?? [];
    if (sources.length) sources.forEach(append);
    else append();
    dialog.showModal();
  });
  $('slide-sources-close').addEventListener('click', () => dialog.close());
  add.addEventListener('click', () => append().focus());
  $('slide-sources-form').addEventListener('submit', event => {
    event.preventDefault();
    const state = current();
    if (state.busy || state.name !== name || state.slide?.id !== slideId) {
      status.textContent = '編集中のページが切り替わりました。開き直してください。';
      return;
    }
    const sources = [...rows.children].map(row => {
      const get = key => row.querySelector(`[data-source="${key}"]`);
      const title = get('title').value.trim(), locator = get('locator').value.trim(), url = get('url').value.trim();
      return { title, ...(locator ? { locator } : {}), ...(url ? { url } : {}), ...(get('public').checked ? { public: true } : {}) };
    });
    const problems = validateSlideSources(sources);
    if (problems.length) { status.textContent = problems.join('\n'); return; }
    commit(sources);
    dialog.close();
  });
  return { sync(slide) {
    const count = slide?.sources?.length ?? 0;
    open.textContent = count ? `スライドの出典（${count}件）` : 'スライドの出典';
  } };
}
