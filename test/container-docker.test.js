import assert from "node:assert/strict";
import { test } from "node:test";
import "../public/containers/docker.js";

const { buildPlan, initialRuntime, runCommand, simulate, visits } = globalThis.ContainerLab.dockerModel;
const correct = { port: "correct", mount: false };

test("illustrative cache keeps restore after an application source edit", () => {
  const flags = change => buildPlan(change).map(layer => layer.cached);
  assert.deepEqual(flags("initial"), [false, false, false, false, false]);
  assert.deepEqual(flags("same"), [true, true, true, true, true]);
  assert.deepEqual(flags("source"), [true, true, false, false, false]);
  assert.deepEqual(flags("project"), flags("initial"));
  assert.throws(() => buildPlan("__proto__"), RangeError);
});

test("port mappings stay with the named container until it is stopped and recreated", () => {
  const starting = initialRuntime();
  const wrong = simulate(starting, "run", { port: "wrong", mount: false }).state;
  assert.equal(starting.container, null);
  assert.equal(simulate(wrong, "root", correct).outcome, "blocked");
  assert.match(simulate(wrong, "ps").output, /18080->80\/tcp/);
  assert.match(simulate(wrong, "logs").output, /8080/);
  for (const invalid of ["run", "remove"]) {
    assert.equal(simulate(wrong, invalid, correct).state, wrong);
  }
  const stopped = simulate(wrong, "stop").state;
  assert.equal(simulate(stopped, "start", correct).state.container.port, "wrong");
  const removed = simulate(stopped, "remove").state;
  const fixed = simulate(removed, "run", correct).state;
  assert.equal(fixed.container.id, 2);
  assert.match(simulate(fixed, "root").output, /200 OK/);
  assert.match(simulate(fixed, "ready").output, /200 OK/);
});

test("container-local writes survive restarting and are discarded when the container is removed", () => {
  let state = simulate(initialRuntime(), "run", correct).state;
  state = simulate(state, "write").state;
  assert.equal(visits(state), 1);
  state = simulate(state, "stop").state;
  assert.equal(simulate(state, "write").outcome, "blocked");
  state = simulate(state, "start").state;
  assert.match(simulate(state, "read").output, /"visits":1/);
  state = simulate(simulate(state, "stop").state, "remove").state;
  state = simulate(state, "run", correct).state;
  assert.match(simulate(state, "read").output, /"visits":0/);
});

test("named volume survives removal and only appears inside containers that mount it", () => {
  const volume = { ...correct, mount: true };
  let state = simulate(initialRuntime(), "run", volume).state;
  state = simulate(simulate(state, "write").state, "write").state;
  state = simulate(simulate(state, "stop").state, "remove").state;
  assert.equal(state.volumeVisits, 2);
  state = simulate(state, "run", correct).state;
  assert.match(simulate(state, "read").output, /"visits":0/);
  state = simulate(simulate(state, "stop").state, "remove").state;
  state = simulate(state, "run", volume).state;
  assert.match(simulate(state, "read").output, /"visits":2/);
});

test("published commands use loopback and requests to unpublished containers reveal the mapping issue", () => {
  const unpublished = { port: "private", mount: true };
  const state = simulate(initialRuntime(), "run", unpublished).state;
  assert.match(runCommand({ ...correct, mount: true }), /-p 127\.0\.0\.1:18080:8080[\s\S]*-v container-lab-data:\/data/);
  assert.doesNotMatch(runCommand(unpublished), /-p /);
  assert.equal(simulate(state, "health").outcome, "blocked");
  assert.match(simulate(state, "health").note, /ポートを公開/);
  assert.throws(() => simulate(state, "constructor"), RangeError);
});
