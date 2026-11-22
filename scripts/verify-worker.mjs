import assert from 'node:assert/strict';
import { on } from 'node:events';
import { readdir } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import { SimulationEngine } from '../dist/packages/simulation/src/engine.js';
import { createSyntheticSurfaceConfig } from '../dist/packages/simulation/src/synthetic-surface.js';

// Execute the actual Vite-built worker using Node message transport. This checks
// bundled startup and command delivery; it does not replace WebGL/browser UI QA.
const assets = new URL('../dist/web/assets/', import.meta.url);
const workerName = (await readdir(assets)).find((name) =>
  /^simulation\.worker-.*\.js$/.test(name),
);
assert.ok(workerName, 'Production worker asset was not generated');
const entry = new URL(workerName, assets).href;
const bridge = `import { parentPort } from 'node:worker_threads';
globalThis.self = globalThis;
globalThis.postMessage = (data) => parentPort.postMessage(data);
parentPort.on('message', (data) => globalThis.onmessage?.({ data }));
await import(${JSON.stringify(entry)});`;
const worker = new Worker(
  new URL(`data:text/javascript,${encodeURIComponent(bridge)}`),
);
const replies = on(worker, 'message', { signal: AbortSignal.timeout(10000) });
async function next() {
  const result = await replies.next();
  assert.ok(!result.done, 'Worker transport ended unexpectedly');
  return result.value[0];
}
async function command(value) {
  worker.postMessage(value);
  return next();
}
try {
  const initial = await next();
  assert.equal(initial.kind, 'SNAPSHOT');
  assert.equal(initial.snapshot.paused, true);
  assert.equal(initial.snapshot.state.tick, 0);
  const stepped = await command({ kind: 'STEP', ticks: 10 });
  const reference = new SimulationEngine(createSyntheticSurfaceConfig());
  reference.scheduleTaxiClearance(10, 'SIM101', 2000);
  reference.scheduleTaxiClearance(10, 'SIM202', 2000);
  reference.stepTicks(10);
  assert.deepEqual(stepped.snapshot.state, reference.getState());
  assert.equal((await command({ kind: 'STEP', ticks: 500 })).kind, 'ERROR');
  assert.equal(
    (await command({ kind: 'SET_RATE', rate: 10 })).snapshot.rate,
    10,
  );
  assert.equal((await command({ kind: 'RESUME' })).snapshot.paused, false);
  const advanced = await next();
  assert.ok(advanced.snapshot.state.tick > 10);
  // Reset/replay has dedicated headless session tests; pause confirms live transport.
  worker.postMessage({ kind: 'PAUSE' });
  let paused = await next();
  while (!paused.snapshot.paused) paused = await next();
  const reset = await command({ kind: 'RESET' });
  assert.equal(reset.snapshot.state.tick, 0);
  assert.equal(reset.snapshot.paused, true);
  assert.deepEqual(reset.snapshot.state.events, []);
  console.log(
    'Built worker smoke check passed: startup, stepping, validation, live clock, pause, and reset.',
  );
} finally {
  await replies.return();
  await worker.terminate();
}
