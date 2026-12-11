const sections = [...document.querySelectorAll('[data-experiment]')];
const links = document.querySelectorAll('.experiment-nav a');

function showExperiment() {
  const requested = sections.find(section => `#${section.dataset.experiment}` === location.hash);
  const selected = requested ?? sections[0];
  for (const section of sections) section.hidden = section !== selected;
  for (const link of links) {
    if (link.hash === `#${selected.dataset.experiment}`) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}

window.addEventListener('hashchange', showExperiment);
showExperiment();

const requestButtons = document.querySelectorAll('[data-request]');
const networkResult = document.querySelector('#network-result');

async function requestForecast(filename) {
  for (const button of requestButtons) button.disabled = true;
  const start = performance.now();
  networkResult.textContent = `GET ${filename} …`;

  let response;
  try {
    response = await fetch(new URL(`./data/${filename}`, import.meta.url));
    const body = response.ok ? JSON.stringify(await response.json(), null, 2) : '';
    const elapsed = Math.round(performance.now() - start);
    networkResult.textContent = `HTTP ${response.status} · ${elapsed} ms${body ? `\n${body}` : ''}`;
  } catch {
    networkResult.textContent = response
      ? `HTTP ${response.status} · JSON の読み込みに失敗`
      : '通信に失敗 · HTTP レスポンスなし';
  } finally {
    for (const button of requestButtons) button.disabled = false;
  }
}

for (const button of requestButtons) {
  button.addEventListener('click', () => void requestForecast(button.dataset.request));
}

function calculatePrice(unitPrice, discountRate) {
  const discount = unitPrice * discountRate;
  // Sources の演習で調べる、意図的に誤った式。
  return unitPrice + discount;
}

document.querySelector('#calculate').addEventListener('click', () => {
  const unitPrice = 1200;
  const discountRate = 0.2;
  const total = calculatePrice(unitPrice, discountRate);
  console.table({ unitPrice, discount: unitPrice * discountRate, total });
  document.querySelector('#price-result').textContent = `計算結果 ¥${total.toLocaleString('ja-JP')}`;
});

const densityKey = 'devtools-lab:density';
const density = document.querySelector('#density');
const observations = document.querySelector('#observation-list');
const storageResult = document.querySelector('#storage-result');

function showDensity(value) {
  density.value = value === 'compact' ? 'compact' : 'comfortable';
  observations.classList.toggle('compact', density.value === 'compact');
}

try {
  showDensity(localStorage.getItem(densityKey));
} catch {
  storageResult.textContent = 'ブラウザーで Local Storage が利用できません。';
}

density.addEventListener('change', () => {
  showDensity(density.value);
  try {
    localStorage.setItem(densityKey, density.value);
    storageResult.textContent = `保存した値は ${density.value} です。`;
  } catch {
    storageResult.textContent = '設定を保存できませんでした。';
  }
});

document.querySelector('#clear-density').addEventListener('click', () => {
  try {
    localStorage.removeItem(densityKey);
    showDensity('comfortable');
    storageResult.textContent = '保存設定を削除しました。';
  } catch {
    storageResult.textContent = '保存設定を削除できませんでした。';
  }
});

const observationsByNight = [18, 24, 12, 30];

function totalObservations() {
  return observationsByNight.reduce((total, count) => total + count, 0);
}

function repeatAggregation(targetDuration) {
  const until = performance.now() + targetDuration;
  let total;
  do {
    total = totalObservations();
  } while (performance.now() < until);
  return total;
}

function measureAggregation(name, targetDuration) {
  const start = performance.now();
  const total = repeatAggregation(targetDuration);
  const duration = performance.now() - start;
  performance.measure(name, { start, duration });
  document.querySelector('#performance-result').textContent =
    `${name} · ${duration.toFixed(2)} ms\n観測件数 ${total}`;
}

document.querySelector('#run-slow').addEventListener('click', () => measureAggregation('lab:slow', 160));
document.querySelector('#run-fast').addEventListener('click', () => measureAggregation('lab:fast', 12));

const viewportWidth = document.querySelector('#viewport-width');
function showViewportWidth() {
  viewportWidth.value = document.documentElement.clientWidth;
}
window.addEventListener('resize', showViewportWidth);
showViewportWidth();
