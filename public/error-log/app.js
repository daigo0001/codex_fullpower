import { examples, references } from './examples.js';
import { errorScenarios, findings, incidentLogs, sources, stages } from './model.js';

const get = id => document.getElementById(id);
const text = (id, value) => { get(id).textContent = value; };
const make = (tag, value, className) => {
  const node = document.createElement(tag);
  if (value != null) node.textContent = value;
  if (className) node.className = className;
  return node;
};

function addSwitches(group, choices, onChange) {
  const buttons = choices.map(([key, label]) => {
    const button = make('button', label);
    button.type = 'button';
    button.addEventListener('click', () => {
      select(key);
      onChange(key);
    });
    return button;
  });
  function select(key) {
    for (let i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute('aria-pressed', String(choices[i][0] === key));
    }
  }
  group.replaceChildren(...buttons);
  select(choices[0][0]);
}

const scenarioPicker = get('error-scenario');
for (const [key, option] of Object.entries(errorScenarios)) {
  scenarioPicker.add(new Option(option.label, key));
}
let scenario = errorScenarios[scenarioPicker.value];
let stepIndex = -1;
let format = 'mvc';
const stageNodes = stages.map(stage => {
  const node = make('li');
  node.append(make('span', stage));
  return node;
});
get('error-stages').replaceChildren(...stageNodes);

function renderTraceLogs() {
  const filter = get('trace-filter').value.trim().toLowerCase();
  const logs = scenario.logs.filter(log => log.traceId.toLowerCase().includes(filter));
  text('trace-count', `${logs.length} 件 / ${scenario.logs.length} 件`);
  get('trace-logs').replaceChildren(...logs.map(log => {
    const row = make('li');
    const heading = make('div', null, 'log-line');
    heading.append(make('span', log.level, 'level'), make('strong', log.event), make('span', log.source, 'help'));
    row.append(heading, make('p', log.detail), make('code', log.traceId));
    return row;
  }));
}

function renderResponse(complete) {
  const status = get('response-status');
  status.hidden = !complete;
  status.textContent = complete ? `${scenario.status} ${scenario.statusText}` : '';
  status.dataset.errorType = scenario.status >= 500 ? 'server' : 'client';
  const body = format === 'mvc'
    ? `${scenario.message}\n照会 ID  ${scenario.traceId}`
    : JSON.stringify(scenario.problem, null, 2);
  text('response-body', complete ? body : '最後のステップで応答が表示されます。');
}

function renderError() {
  const step = scenario.steps[stepIndex];
  const complete = stepIndex === scenario.steps.length - 1;
  const traversed = scenario.steps.slice(0, stepIndex + 1);
  for (const [index, node] of stageNodes.entries()) {
    const visited = traversed.some(frame => frame.stage === index);
    node.dataset.state = index === step?.stage ? 'current' : visited ? 'passed' : complete ? 'skipped' : 'pending';
    if (node.dataset.state === 'skipped') {
      node.setAttribute('aria-label', `${stages[index]}（通過しない）`);
    } else {
      node.removeAttribute('aria-label');
    }
    if (index === step?.stage) node.setAttribute('aria-current', 'step');
    else node.removeAttribute('aria-current');
  }
  text('scenario-note', scenario.summary);
  text('step-position', step ? `ステップ ${stepIndex + 1} / ${scenario.steps.length}` : '実行待ち');
  text('step-title', step?.title ?? '更新リクエストを送ってみましょう');
  text('step-detail', step?.detail ?? '処理が通った場所と、応答が決まった理由をステップごとに確認できます。');
  get('previous-step').disabled = stepIndex <= 0;
  get('next-step').disabled = !step || complete;
  get('diagnostics').hidden = !complete;
  renderResponse(complete);
  if (complete) renderTraceLogs();
}

scenarioPicker.addEventListener('change', () => {
  scenario = errorScenarios[scenarioPicker.value];
  stepIndex = -1;
  get('trace-filter').value = '';
  renderError();
});
get('send-request').addEventListener('click', () => {
  stepIndex = 0;
  get('trace-filter').value = '';
  renderError();
  get('next-step').focus({ preventScroll: true });
});
get('previous-step').addEventListener('click', () => {
  stepIndex--;
  renderError();
  if (get('previous-step').disabled) get('next-step').focus({ preventScroll: true });
});
get('next-step').addEventListener('click', () => {
  stepIndex++;
  renderError();
  if (get('next-step').disabled) get('previous-step').focus({ preventScroll: true });
});
for (const button of get('response-options').querySelectorAll('button')) {
  button.addEventListener('click', () => {
    format = button.dataset.format;
    for (const option of get('response-options').querySelectorAll('button')) {
      option.setAttribute('aria-pressed', String(option === button));
    }
    renderResponse(stepIndex === scenario.steps.length - 1);
  });
}
get('trace-filter').addEventListener('input', renderTraceLogs);
get('search-trace').addEventListener('click', () => {
  get('trace-filter').value = scenario.traceId;
  renderTraceLogs();
});
renderError();

let sourceKey = 'http';
let pageIndex = 0;
const pageSize = 8;
const eventRows = get('event-rows');
const eventTable = eventRows.closest('.event-table-wrap');
const eventFilter = get('event-filter');
const minuteCounts = new Map();
for (const log of incidentLogs) {
  if (log.source !== 'http') continue;
  const minute = log.time.slice(0, 5);
  minuteCounts.set(minute, (minuteCounts.get(minute) ?? 0) + 1);
}
const peak = Math.max(1, ...minuteCounts.values());
const bars = [...minuteCounts].map(([minute, count]) => {
  const button = make('button', null, 'traffic-bar');
  button.type = 'button';
  button.dataset.minute = minute;
  button.setAttribute('aria-label', `${minute}、${count} 件`);
  const column = make('span', null, 'traffic-column');
  column.style.setProperty('--height', `${100 * count / peak}%`);
  column.append(make('strong', count));
  button.append(column, make('span', minute, 'timestamp'));
  button.addEventListener('click', () => {
    eventFilter.value = eventFilter.value === minute ? '' : minute;
    pageIndex = 0;
    renderEvents();
  });
  return button;
});
get('traffic-bars').replaceChildren(...bars);

function showEvent(log, button) {
  for (const option of eventRows.querySelectorAll('button')) {
    option.setAttribute('aria-pressed', String(button === option));
  }
  text('event-source', log ? sources[log.source].label : '');
  text('event-title', log?.event ?? '一致するログがありません');
  text('event-description', log?.detail ?? '絞り込みの条件を変更できます。');
  const fields = [
    ['時刻（JST）', log?.time],
    ['アカウント ID', log?.actor],
    ['対象', log?.target],
    ['結果', log?.result],
  ].filter(([, value]) => value);
  get('event-fields').replaceChildren(...fields.map(([label, value]) => {
    const row = make('div');
    row.append(make('dt', label), make('dd', value));
    return row;
  }));
}

function renderEvents() {
  const filter = eventFilter.value.trim().toLowerCase();
  const keywords = filter.split(/\s+/u).filter(Boolean);
  for (const bar of bars) {
    bar.setAttribute('aria-pressed', String(filter === bar.dataset.minute));
  }
  const sourceLogs = incidentLogs.filter(log => log.source === sourceKey);
  const logs = sourceLogs.filter(log => {
    const searchable = [log.time, log.event, log.detail, log.actor, log.target, log.result].join(' ').toLowerCase();
    return keywords.every(keyword => searchable.includes(keyword));
  });
  const pageCount = Math.max(1, Math.ceil(logs.length / pageSize));
  pageIndex = Math.min(pageIndex, pageCount - 1);
  const visible = logs.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize);
  text('source-note', sources[sourceKey].summary);
  text('event-count', `${logs.length} 件 / ${sourceLogs.length} 件`);
  text('event-page', `${pageIndex + 1} / ${pageCount}`);
  get('previous-page').disabled = pageIndex === 0;
  get('next-page').disabled = pageIndex + 1 === pageCount;

  const rows = visible.map(log => {
    const row = make('tr');
    const event = make('td');
    const button = make('button', log.event, 'event-button');
    button.type = 'button';
    button.setAttribute('aria-label', `${log.time} ${log.event}${log.target ? ` ${log.target}` : ''}`);
    button.addEventListener('click', () => showEvent(log, button));
    event.append(button);
    if (log.target && !log.event.includes(log.target)) {
      event.append(make('span', log.target, 'event-target'));
    }
    row.append(make('td', log.time, 'timestamp'), event, make('td', log.result || '—', 'event-result'));
    return row;
  });
  eventRows.replaceChildren(...rows);
  eventTable.scrollTop = 0;
  showEvent(visible[0], rows[0]?.querySelector('button'));
}

const sourceChoices = Object.entries(sources).map(([id, source]) => [id, source.label]);
addSwitches(get('source-options'), sourceChoices, id => {
  sourceKey = id;
  pageIndex = 0;
  if (!minuteCounts.has(eventFilter.value)) eventFilter.value = '';
  renderEvents();
});
eventFilter.addEventListener('input', () => {
  pageIndex = 0;
  renderEvents();
});
get('previous-page').addEventListener('click', () => {
  pageIndex--;
  renderEvents();
  if (get('previous-page').disabled) get('next-page').focus({ preventScroll: true });
});
get('next-page').addEventListener('click', () => {
  pageIndex++;
  renderEvents();
  if (get('next-page').disabled) get('previous-page').focus({ preventScroll: true });
});
renderEvents();

const answers = findings.map(finding => {
  const item = make('div', null, 'finding');
  const label = make('label', finding.text);
  label.htmlFor = `finding-${finding.id}`;
  const picker = make('select');
  picker.id = label.htmlFor;
  picker.required = true;
  picker.add(new Option('選択してください', ''));
  picker.add(new Option('確認できた', 'confirmed'));
  picker.add(new Option('追加確認が必要', 'unknown'));
  const feedback = make('p', null, 'finding-feedback');
  feedback.hidden = true;
  picker.addEventListener('change', () => {
    feedback.hidden = true;
    text('findings-score', '');
  });
  item.append(label, picker, feedback);
  get('findings-choices').append(item);
  return { finding, picker, feedback };
});

get('findings-form').addEventListener('submit', event => {
  event.preventDefault();
  let score = 0;
  for (const { finding, picker, feedback } of answers) {
    const correct = (picker.value === 'confirmed') === finding.confirmed;
    if (correct) score++;
    feedback.dataset.correct = String(correct);
    feedback.textContent = `${correct ? '正解。' : finding.confirmed ? '確認できます。' : '追加確認が必要です。'}${finding.explanation}`;
    feedback.hidden = false;
  }
  text('findings-score', `${score} / ${findings.length} 件の判定が一致しました。`);
});

function showExample(example) {
  text('example-title', example.label);
  text('example-note', example.note);
  text('example-source', example.source);
  get('example-source').parentElement.scrollTo(0, 0);
}
addSwitches(get('example-options'), examples.map(example => [example.id, example.label]), id => {
  showExample(examples.find(example => example.id === id));
});
showExample(examples[0]);

get('references').replaceChildren(...references.map(reference => {
  const item = make('li');
  const link = make('a', reference.label);
  link.href = reference.href;
  item.append(link);
  return item;
}));
