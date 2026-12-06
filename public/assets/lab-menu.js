const portalUrl = new URL('../', import.meta.url);
const pathKey = url => url.pathname.replace(/\/(?:index\.html)?$/u, '');
const currentPath = pathKey(new URL(location.href));

function element(tag, className, label) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (label) node.textContent = label;
  return node;
}

function icon(shape) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.7');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', shape);
  svg.append(path);
  return svg;
}

function readCatalog(page) {
  return [...page.querySelectorAll('.app-group')].map(group => ({
    title: group.querySelector('.group-title').textContent.trim(),
    topic: group.dataset.topic,
    apps: [...group.querySelectorAll('.app-grid > .app-card')].map(card => ({
      title: card.querySelector('h2').textContent.trim(),
      url: new URL(card.getAttribute('href'), portalUrl),
      icon: card.querySelector('.app-icon svg').cloneNode(true),
    })),
  })).filter(group => group.apps.length);
}

const nav = element('nav', 'codex-lab-nav');
nav.setAttribute('aria-label', 'Codex Lab メニュー');
const dock = element('div', 'codex-lab-nav-inner');
const home = element('a', 'codex-lab-nav-item');
home.href = portalUrl.href;
home.append(icon('m3 11 9-8 9 8M5 10v10h5v-6h4v6h5V10'), element('span', '', 'ホーム'));
if (currentPath === pathKey(portalUrl)) home.setAttribute('aria-current', 'page');

const launcher = element('button', 'codex-lab-nav-item');
launcher.type = 'button';
launcher.setAttribute('aria-haspopup', 'dialog');
launcher.setAttribute('aria-expanded', 'false');
launcher.setAttribute('aria-controls', 'codex-lab-picker');
launcher.append(icon('M3.5 3.5h6v6h-6zm11 0h6v6h-6zm-11 11h6v6h-6zm11 0h6v6h-6z'), element('span', '', 'ラボ一覧'));
dock.append(home, launcher);
nav.append(dock);

const picker = element('dialog', 'codex-lab-picker');
picker.id = 'codex-lab-picker';
picker.setAttribute('aria-labelledby', 'codex-lab-picker-title');
const sheet = element('div', 'codex-lab-picker-sheet');
const heading = element('header', 'codex-lab-picker-header');
const title = element('h2', '', 'ラボ一覧');
title.id = 'codex-lab-picker-title';
const close = element('button', 'codex-lab-picker-close');
close.type = 'button';
close.setAttribute('aria-label', '閉じる');
close.setAttribute('autofocus', '');
close.append(icon('m6 6 12 12M6 18 18 6'));
heading.append(title, close);

const content = element('div', 'codex-lab-picker-content');
const status = element('p', 'codex-lab-picker-status');
status.setAttribute('role', 'status');
const retry = element('button', 'codex-lab-picker-retry', '再読み込み');
retry.type = 'button';
retry.hidden = true;
content.append(status, retry);
sheet.append(heading, content);
picker.append(sheet);

let hasCatalog = false;
let loading = false;
function showCatalog(groups) {
  const grid = element('div', 'codex-lab-picker-grid');
  for (const [index, group] of groups.entries()) {
    const panel = element('section', 'codex-lab-picker-group');
    const heading = element('h3', 'codex-lab-picker-group-title', group.title);
    const tiles = element('div', 'codex-lab-picker-group-tiles');
    heading.id = `codex-lab-picker-group-${index + 1}`;
    panel.dataset.topic = group.topic;
    panel.setAttribute('aria-labelledby', heading.id);

    for (const app of group.apps) {
      const link = element('a', 'codex-lab-picker-tile');
      link.href = app.url.href;
      link.dataset.topic = group.topic;
      if (currentPath === pathKey(app.url)) link.setAttribute('aria-current', 'page');
      const art = element('span', 'codex-lab-picker-icon');
      art.setAttribute('aria-hidden', 'true');
      art.append(app.icon);
      link.append(art, element('span', 'codex-lab-picker-label', app.title));
      tiles.append(link);
    }

    panel.append(heading, tiles);
    grid.append(panel);
  }
  content.replaceChildren(grid);
  hasCatalog = true;
}

async function loadCatalog() {
  if (hasCatalog || loading) return;
  loading = true;
  if (document.activeElement === retry) close.focus();
  status.textContent = 'ラボ一覧を読み込んでいます…';
  retry.hidden = true;

  try {
    const response = await fetch(portalUrl);
    if (!response.ok) throw new Error('Portal response unavailable');
    const page = document.createElement('template');
    page.innerHTML = await response.text();
    const groups = readCatalog(page.content);
    if (!groups.length) throw new Error('Portal catalog unavailable');
    showCatalog(groups);
  } catch {
    status.textContent = 'ラボ一覧を読み込めませんでした。';
    retry.hidden = false;
  } finally {
    loading = false;
  }
}

const localGroups = readCatalog(document);
if (localGroups.length) showCatalog(localGroups);

function closePicker() {
  picker.close();
  launcher.setAttribute('aria-expanded', 'false');
  launcher.focus({ preventScroll: true });
}

launcher.addEventListener('click', () => {
  picker.showModal();
  launcher.setAttribute('aria-expanded', 'true');
  void loadCatalog();
});
close.addEventListener('click', closePicker);
retry.addEventListener('click', loadCatalog);
picker.addEventListener('cancel', event => {
  event.preventDefault();
  closePicker();
});

let pressedBackdrop = false;
picker.addEventListener('pointerdown', event => {
  pressedBackdrop = event.target === picker && event.button === 0;
});
picker.addEventListener('click', event => {
  if (pressedBackdrop && event.target === picker) closePicker();
  pressedBackdrop = false;
});

content.addEventListener('click', event => {
  const link = event.target.closest('a.codex-lab-picker-tile');
  if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (link.hasAttribute('aria-current')) event.preventDefault();
  closePicker();
});

document.body.append(nav, picker);
document.documentElement.setAttribute('data-codex-lab-menu', '');
