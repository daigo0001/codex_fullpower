import { examples } from './examples.js';
import { authorize, incidents, incidentSteps, initialTickets, loginSteps, operations, outcomes, people } from './model.js';

const byId = id => document.getElementById(id);
const makeButton = label => Object.assign(document.createElement('button'), { type: 'button', textContent: label });
const setText = (id, value) => { byId(id).textContent = value; };

function showStatus(element, status) {
  element.hidden = status == null;
  element.textContent = status == null ? '' : `${status} ${outcomes[status]}`;
  element.dataset.tone = status >= 400 ? 'denied' : status === 302 ? 'redirect' : 'ok';
}

const codeMenu = byId('code-menu');
const codeButtons = new Map();
function showCode(key) {
  const example = examples[key];
  for (const [id, button] of codeButtons) button.setAttribute('aria-pressed', String(id === key));
  setText('code-title', example.label);
  setText('code-note', example.note);
  setText('code-example', example.source);
  byId('code-example').parentElement.scrollTo(0, 0);
}
for (const [key, example] of Object.entries(examples)) {
  const button = makeButton(example.label);
  button.addEventListener('click', () => showCode(key));
  codeButtons.set(key, button);
  codeMenu.append(button);
}
showCode('program');

function createTrace(container) {
  container.append(byId('trace-template').content.cloneNode(true));
  const find = selector => container.querySelector(selector);
  const previous = find('[data-prev]');
  const next = find('[data-next]');
  const position = find('[data-position]');
  const actorRow = find('.actors');
  const signal = find('.signal');
  const routeLabel = find('[data-route-label]');
  const stepList = find('.steps');
  const title = find('[data-step-title]');
  const detail = find('[data-step-detail]');
  const wire = find('[data-step-wire]');
  const codeLink = find('[data-code-link]');
  let frames, actors, index, actorNodes, stepButtons;

  function move(destination) {
    index = Math.max(0, Math.min(destination, frames.length - 1));
    const frame = frames[index];
    previous.disabled = index === 0;
    next.disabled = index === frames.length - 1;
    position.textContent = `${index + 1} / ${frames.length}`;
    for (const [i, button] of stepButtons.entries()) {
      if (i === index) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
    }
    for (const [i, node] of actorNodes.entries()) {
      node.toggleAttribute('data-active', i === frame.from || i === frame.to);
    }
    signal.style.setProperty('--from', Math.min(frame.from, frame.to) * 2 + 2);
    signal.style.setProperty('--to', Math.max(frame.from, frame.to) * 2 + 2);
    signal.dataset.direction = frame.from === frame.to ? 'local' : frame.from < frame.to ? 'right' : 'left';
    routeLabel.textContent = frame.from === frame.to
      ? `${actors[frame.from][1]} 内で処理`
      : `${actors[frame.from][1]} → ${actors[frame.to][1]}`;
    title.textContent = frame.label;
    detail.textContent = frame.detail;
    wire.textContent = frame.wire;
    codeLink.textContent = `対応するコード · ${examples[frame.code].label} ↗`;
  }

  previous.addEventListener('click', () => {
    move(index - 1);
    if (previous.disabled) next.focus({ preventScroll: true });
  });
  next.addEventListener('click', () => {
    move(index + 1);
    if (next.disabled) previous.focus({ preventScroll: true });
  });
  codeLink.addEventListener('click', () => {
    const key = frames[index].code;
    showCode(key);
    codeButtons.get(key).focus({ preventScroll: true });
  });

  return {
    move,
    set(steps, participants, status) {
      frames = steps;
      actors = participants;
      find('.diagram').style.setProperty('--actors', actors.length);
      actorNodes = actors.map(([mark, name]) => {
        const node = document.createElement('div');
        node.className = 'actor';
        const icon = document.createElement('span');
        icon.className = 'actor-mark';
        icon.textContent = mark;
        node.append(icon, name);
        return node;
      });
      actorRow.replaceChildren(...actorNodes);
      stepButtons = frames.map((frame, i) => {
        const button = makeButton(String(i + 1));
        button.title = frame.label;
        button.setAttribute('aria-label', `${i + 1} · ${frame.label}`);
        button.addEventListener('click', () => move(i));
        return button;
      });
      stepList.replaceChildren(...stepButtons);
      showStatus(find('[data-trace-status]'), status);
      move(0);
    },
  };
}

const browser = ['WEB', 'ブラウザー'];
const mvc = ['MVC', 'MVC アプリ'];
const entra = ['ID', 'Entra ID'];
const login = createTrace(byId('login-trace'));
login.set(loginSteps, [browser, mvc, entra]);
byId('start-login').addEventListener('click', () => login.move(1));

const incident = byId('incident');
for (const [key, scenario] of Object.entries(incidents)) incident.add(new Option(scenario.label, key));
const troubleshooting = createTrace(byId('incident-trace'));
function showIncident() {
  const scenario = incidents[incident.value];
  const actors = scenario.api
    ? [['HTTP', 'API クライアント'], ['API', '問い合わせ API']]
    : [browser, mvc, entra];
  troubleshooting.set(incidentSteps(scenario), actors, scenario.status);
}
incident.addEventListener('change', showIncident);
showIncident();

const personPicker = byId('person');
const ticketPicker = byId('ticket');
const operationPicker = byId('operation');
for (const [key, operation] of Object.entries(operations)) operationPicker.add(new Option(operation.label, key));
const screenActions = [...document.querySelectorAll('[data-operation]')];
const visibility = byId('visibility');
let tickets = initialTickets;

function currentSelection() {
  return {
    person: people[personPicker.value],
    ticket: tickets.find(ticket => ticket.id === ticketPicker.value),
  };
}

function showAccess() {
  const { person, ticket } = currentSelection();
  setText('role', person.role);
  setText('owner', person.oid === ticket.owner ? '一致する' : '一致しない');
  setText('assignee', person.oid === ticket.assignee ? '一致する' : '一致しない');
  setText('ticket-status', ticket.id + (authorize(person, ticket, 'read').status === 200 ? ` · ${ticket.status}` : ''));
  setText('request', operations[operationPicker.value].request(ticket));

  const rules = [];
  for (const button of screenActions) {
    const key = button.dataset.operation;
    const result = authorize(person, ticket, key);
    button.hidden = result.status !== 200;
    const item = document.createElement('li');
    const label = document.createElement('strong');
    label.textContent = `${operations[key].label} · ${button.hidden ? '非表示' : '表示'}`;
    item.append(label, `　${result.check}`);
    rules.push(item);
  }
  visibility.replaceChildren(...rules);
  byId('no-actions').hidden = screenActions.some(button => !button.hidden);
}

function showAccessResult(result) {
  showStatus(byId('access-status'), result?.status);
  setText('access-check', result?.check ?? '');
  setText('access-reason', result?.reason ?? '操作を実行すると、判定条件と応答が表示されます。');
  setText('access-body', result?.body ?? '');
  byId('access-body').hidden = !result?.body;
}

function sendOperation() {
  const { person, ticket } = currentSelection();
  const operation = operationPicker.value;
  const result = authorize(person, ticket, operation);
  if (operation === 'update' && result.status === 200) {
    tickets = tickets.map(item => item === ticket ? { ...item, status: '対応中' } : item);
  }
  showAccess();
  showAccessResult(result);
}

for (const picker of [personPicker, ticketPicker, operationPicker]) {
  picker.addEventListener('change', () => {
    showAccess();
    showAccessResult();
  });
}
for (const button of screenActions) {
  button.addEventListener('click', () => {
    operationPicker.value = button.dataset.operation;
    sendOperation();
    if (button.hidden) byId('send').focus({ preventScroll: true });
  });
}
byId('send').addEventListener('click', sendOperation);
byId('reset-tickets').addEventListener('click', () => {
  tickets = initialTickets;
  showAccess();
  showAccessResult({ check: '初期状態に戻しました', reason: '両方の問い合わせの状態が「新規」になりました。' });
});
showAccess();
showAccessResult();
