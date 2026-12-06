import assert from 'node:assert/strict';
import test from 'node:test';
import { errorScenarios, findings, incidentLogs, sources, stages } from '../public/error-log/model.js';

test('each update error takes the correct stages and keeps diagnostic details out of the response', () => {
  const expected = {
    forbidden: [403, [0, 1, 4]],
    conflict: [409, [0, 1, 2, 4]],
    exception: [500, [0, 1, 2, 3, 4]],
  };

  assert.equal(stages.length, 5);
  for (const [key, [status, visitedStages]] of Object.entries(expected)) {
    const current = errorScenarios[key];
    assert.equal(current.status, status);
    assert.equal(current.problem.status, status);
    assert.equal(current.problem.traceId, current.traceId);
    assert.match(current.traceId, /^[a-f0-9]{32}$/u);
    assert.deepEqual(current.steps.map(step => step.stage), visitedStages);
    assert.ok(current.logs.some(log => log.traceId === current.traceId));
    assert.ok(current.logs.some(log => log.traceId !== current.traceId));
    assert.doesNotMatch(JSON.stringify(current.problem), /SqlException|OpenAsync|employee-ren|expectedVersion/u);
  }
  assert.ok(errorScenarios.exception.logs.some(log => log.traceId === errorScenarios.exception.traceId && log.detail.includes('SqlException')));
});

test('the incident records 80 distinct successful detail responses for the administrator account', () => {
  const attributable = incidentLogs.filter(row => row.source === 'audit'
    && row.actor === 'employee-rin' && row.event === 'TicketDetailReturned' && row.result === '200');
  assert.equal(attributable.length, 80);
  assert.equal(new Set(attributable.map(row => row.target)).size, 80);
  assert.equal(attributable[0].time, '02:13:05');
  assert.equal(attributable.at(-1).time, '02:19:40');

  const http = incidentLogs.filter(row => row.source === 'http');
  assert.ok(http.every(row => row.actor === ''));
  const successfulHttp = new Set(http.filter(row => row.result === '200').map(row => row.time + ' ' + row.target));
  for (const row of attributable) assert.ok(successfulHttp.has(row.time + ' ' + row.target));
  assert.ok(incidentLogs.some(row => row.source === 'audit' && row.actor === 'employee-aoi'));
  assert.ok(incidentLogs.some(row => row.source === 'entra' && row.actor === 'employee-rin'
    && row.time < attributable[0].time && row.result === '成功'));
});

test('the investigation timeline covers all sources and distinguishes facts from hypotheses', () => {
  assert.deepEqual(new Set(incidentLogs.map(row => row.source)), new Set(Object.keys(sources)));
  assert.equal(new Set(incidentLogs.map(row => row.id)).size, incidentLogs.length);
  assert.deepEqual(incidentLogs.map(row => row.time), incidentLogs.map(row => row.time).sort());
  assert.ok(incidentLogs.every(row => /^\d{2}:\d{2}:\d{2}$/u.test(row.time)));
  assert.deepEqual(findings.filter(finding => finding.confirmed).map(finding => finding.id), ['signin', 'responses']);
  assert.deepEqual(findings.filter(finding => !finding.confirmed).map(finding => finding.id), ['real-operator', 'exfiltration']);
});
