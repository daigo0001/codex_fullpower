import assert from 'node:assert/strict';
import test from 'node:test';
import { authorize, incidents, incidentSteps, initialTickets, loginSteps, people } from '../public/auth/model.js';

test('ticket details depend on the saved owner and tenant even after sign-in', () => {
  const [own, other] = initialTickets;
  assert.equal(authorize(people.applicant, own, 'read').status, 200);
  assert.equal(authorize(people.applicant, other, 'read').status, 404);
  assert.equal(authorize(people.applicant, undefined, 'read').status, 404);
  assert.equal(authorize(people.admin, other, 'read').status, 200);
  assert.equal(authorize(people.admin, { ...other, tid: 'other-company' }, 'read').status, 404);
});

test('update requires both the right role and assignment, or the administrator role', () => {
  const [assigned, unassigned] = initialTickets;
  assert.equal(authorize(people.applicant, assigned, 'update').status, 403);
  assert.equal(authorize(people.agent, assigned, 'update').status, 200);
  assert.equal(authorize(people.agent, unassigned, 'read').status, 200);
  assert.equal(authorize(people.agent, unassigned, 'update').status, 403);
  assert.equal(authorize(people.admin, unassigned, 'update').status, 200);
  assert.equal(authorize(people.admin, { ...assigned, status: '対応中' }, 'update').status, 409);
  assert.equal(authorize(people.agent, assigned, 'admin').status, 403);
  assert.equal(authorize(people.admin, undefined, 'admin').status, 200);
});

test('authentication failures end before role evaluation in the incident trace', () => {
  for (const [key, status] of Object.entries({
    anonymous: 302, expired: 302, 'api-missing': 401, audience: 401,
    'web-denied': 403, 'api-denied': 403, 'api-ok': 200,
  })) {
    const frames = incidentSteps(incidents[key]);
    const response = frames.find(frame => frame.from === 1 && frame.to === 0);
    assert.match(response.wire, new RegExp(`^${status} `), key);
    assert.equal(frames.some(frame => frame.label === '管理者ポリシーを評価'), status === 200 || status === 403, key);
  }
  assert.deepEqual(loginSteps.filter(frame => frame.wire.includes('POST /token')).map(frame => [frame.from, frame.to]), [[1, 2]]);
  assert.match(loginSteps.at(-1).wire, /^200 OK/u);
});
