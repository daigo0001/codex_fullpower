import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const context = {};
const source = readFileSync(new URL("../public/containers/kubernetes.js", import.meta.url), "utf8");
runInNewContext(source, context);
const { scenarios, timeline, snapshot, request } = context.ContainerLab.kubernetesModel;

test("rolling update preserves two Ready Pods while bringing up one extra Pod", () => {
  for (let index = 0; index < timeline("rollout").length; index++) {
    const state = snapshot("rollout", index);
    assert.equal(state.desired, 2);
    assert.ok(state.pods.length <= 3);
    assert.ok(state.targets.length >= 2);
  }

  const overlap = snapshot("rollout", 3);
  assert.equal(overlap.targets.length, 3);
  assert.equal(request(overlap, 0).version, "1.0");
  assert.equal(request(overlap, 2).version, "1.1");
  const complete = snapshot("rollout", timeline("rollout").length - 1);
  assert.equal(complete.pods.length, 2);
  assert.ok(complete.targets.every((target) => target.version === "1.1"));
});

test("Service sends simulated traffic only to Ready Pods in all scenarios", () => {
  for (const scenario of Object.keys(scenarios)) {
    for (let index = 0; index < timeline(scenario).length; index++) {
      const state = snapshot(scenario, index);
      const observed = new Set();
      for (let count = 0; count < state.pods.length * 2; count++) {
        const target = request(state, count);
        assert.equal(target.state, "ready");
        observed.add(target.name);
      }
      assert.equal(observed.size, state.targets.length);
    }
  }
  assert.equal(request({ targets: [] }, 0), null);
});

test("readiness failure and image pull backoff both keep the old endpoints", () => {
  const unready = snapshot("readiness", 2);
  const missing = snapshot("image", 2);
  assert.equal(unready.pods[2].state, "unready");
  assert.match(unready.event, /503/);
  assert.equal(missing.pods[2].state, "pulling");
  assert.equal(missing.pods[2].version, "missing");
  assert.ok([...unready.targets, ...missing.targets].every((pod) => pod.version === "1.0"));
  assert.match(snapshot("readiness", 3).event, /ProgressDeadlineExceeded/);
});

test("undo restores the old template and then removes the failed new Pod", () => {
  for (const scenario of ["readiness", "image"]) {
    const started = snapshot(scenario, 3, 2);
    assert.equal(started.version, "1.0");
    assert.equal(started.pods.length, 3);
    const finished = snapshot(scenario, 4, 2);
    assert.equal(finished.pods.length, 2);
    assert.ok(finished.targets.every((pod) => pod.version === "1.0"));
  }
  assert.throws(() => timeline("rollout", 0), /Unknown rollout or rollback step/);
});
