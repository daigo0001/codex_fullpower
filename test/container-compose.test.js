import assert from "node:assert/strict";
import test from "node:test";

await import("../public/containers/compose.js");
const { requestSteps, newTrace, move, recreate } = globalThis.ContainerLab.composeModel;

test("default network route reaches api and returns through the published gateway port", () => {
  const steps = requestSteps("normal", "read");
  assert.deepEqual(steps.map(step => step.node), ["host", "gateway", "api", "api", "host"]);
  assert.match(steps[0].command, /127\.0\.0\.1:18081\//);
  assert.equal(steps.at(-1).result, "200 OK");
  assert.equal(steps.some(step => step.record), false);
});

test("the two upstream failures and initial health gate have different traces", () => {
  const loopback = requestSteps("loopback", "read");
  const port = requestSteps("port", "read");
  const waiting = requestSteps("pending", "read");
  assert.equal(loopback.at(-1).result, "502 Bad Gateway");
  assert.ok(loopback.every(step => step.node !== "api"));
  assert.equal(port.at(-1).result, "502 Bad Gateway");
  assert.ok(port.some(step => step.description.includes("api:80")));
  assert.equal(waiting.at(-1).result, "接続失敗");
  assert.match(waiting[1].command, /readyz/);
});

test("visits are written once per successful request, even when revisiting a step", () => {
  assert.match(requestSteps("normal", "write")[0].command, /-d '' -i http:\/\/127\.0\.0\.1:18081\/visits/);
  let state = newTrace("normal", "write");
  for (let step = 0; step < 5; step += 1) state = move(state, 1);
  assert.equal(state.visits, 1);
  state = move(move(state, -1), 1);
  assert.equal(state.visits, 1);
  assert.equal(move(state, 1).step, state.step);
  let failed = newTrace("pending", "write", state.visits);
  for (let step = 0; step < 5; step += 1) failed = move(failed, 1);
  assert.equal(failed.visits, 1);
});

test("container recreation preserves the count until the named volume is removed", () => {
  const state = newTrace("normal", "write", 3);
  const kept = recreate(state);
  assert.equal(kept.visits, 3);
  assert.equal(kept.step, 0);
  assert.equal(move(kept, -1).step, 0);
  assert.equal(recreate(state, true).visits, 0);
});
