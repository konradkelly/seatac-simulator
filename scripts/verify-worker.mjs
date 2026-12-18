import assert from 'node:assert/strict';
import { on } from 'node:events';
import { readdir } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import { SimulationEngine } from '../dist/packages/simulation/src/engine.js';
import { createSyntheticSurfaceConfig } from '../dist/packages/simulation/src/synthetic-surface.js';
import { createCurvedSurfaceConfig } from '../dist/packages/simulation/src/debug-scenarios.js';
import { createSyntheticArrivalConfig } from '../dist/packages/simulation/src/synthetic-arrival.js';
import { createSyntheticArrivalToStandConfig } from '../dist/packages/simulation/src/synthetic-arrival-stand.js';
import { createSyntheticTurnaroundConfig } from '../dist/packages/simulation/src/synthetic-turnaround.js';
import { createSyntheticDepartureGroundConfig } from '../dist/packages/simulation/src/synthetic-departure-ground.js';
import { createSyntheticDepartureConfig } from '../dist/packages/simulation/src/synthetic-departure.js';
import { createSyntheticTrafficConfig } from '../dist/packages/simulation/src/synthetic-traffic.js';
import {
  createRunwayCrossingConfig,
  scheduleRunwayCrossingDemo,
} from '../dist/packages/simulation/src/synthetic-runway.js';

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
const replies = on(worker, 'message', { signal: AbortSignal.timeout(20000) });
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
  assert.equal(initial.snapshot.state.scenarioId, 'SYNTHETIC-TRAFFIC-01');
  assert.equal(initial.snapshot.durationTicks, 17000);
  // Far enough to cover a holding lap, a landing, and the third flight's entry.
  const trafficReference = new SimulationEngine(createSyntheticTrafficConfig());
  trafficReference.stepTicks(4300);
  let traffic;
  for (let index = 0; index < 430; index++)
    traffic = await command({ kind: 'STEP', ticks: 10 });
  assert.equal(Object.keys(traffic.snapshot.state.aircraft).length, 3);
  assert.deepEqual(traffic.snapshot.state, trafficReference.getState());
  await command({ kind: 'LOAD_SCENARIO', scenarioId: 'SYNTHETIC-TAXI-01' });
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
  const curved = await command({
    kind: 'LOAD_SCENARIO',
    scenarioId: 'SYNTHETIC-CURVED-TAXI-01',
  });
  assert.equal(curved.snapshot.durationTicks, 1200);
  assert.equal(curved.snapshot.paused, true);
  const curvedReference = new SimulationEngine(createCurvedSurfaceConfig());
  curvedReference.scheduleTaxiClearance(10, 'SIM101', 2000);
  curvedReference.scheduleTaxiClearance(10, 'SIM202', 2000);
  curvedReference.stepTicks(10);
  assert.deepEqual(
    (await command({ kind: 'STEP', ticks: 10 })).snapshot.state,
    curvedReference.getState(),
  );
  const runway = await command({
    kind: 'LOAD_SCENARIO',
    scenarioId: 'SYNTHETIC-RUNWAY-CROSSING-01',
  });
  assert.equal(
    runway.snapshot.state.scenarioId,
    'SYNTHETIC-RUNWAY-CROSSING-01',
  );
  const runwayReference = new SimulationEngine(createRunwayCrossingConfig());
  scheduleRunwayCrossingDemo(runwayReference);
  runwayReference.stepTicks(10);
  assert.deepEqual(
    (await command({ kind: 'STEP', ticks: 10 })).snapshot.state,
    runwayReference.getState(),
  );
  console.log(
    'Scripted scenarios verified; checking manual command transport.',
  );
  const manual = await command({
    kind: 'LOAD_SCENARIO',
    scenarioId: 'SYNTHETIC-MANUAL-CROSSING-01',
  });
  assert.deepEqual(manual.snapshot.crossingRequests, []);
  const requested = await command({
    kind: 'REQUEST_CROSSING',
    aircraftId: 'SIM101',
  });
  assert.equal(requested.snapshot.state.tick, 0);
  assert.equal(requested.snapshot.crossingRequests[0].status, 'SCHEDULED');
  assert.equal(
    (await command({ kind: 'REQUEST_CROSSING', aircraftId: 'SIM101' })).kind,
    'ERROR',
  );
  const waiting = await command({ kind: 'STEP', ticks: 10 });
  assert.equal(waiting.snapshot.crossingRequests[0].status, 'PENDING');
  assert.equal(waiting.snapshot.state.aircraft.SIM101.groundSpeedMps, 0);
  assert.deepEqual(
    (await command({ kind: 'RESET' })).snapshot.crossingRequests,
    [],
  );
  const arrival = await command({
    kind: 'LOAD_SCENARIO',
    scenarioId: 'SYNTHETIC-ARRIVAL-01',
  });
  assert.equal(arrival.snapshot.durationTicks, 1800);
  const arrivalReference = new SimulationEngine(createSyntheticArrivalConfig());
  arrivalReference.stepTicks(10);
  assert.deepEqual(
    (await command({ kind: 'STEP', ticks: 10 })).snapshot.state,
    arrivalReference.getState(),
  );
  const stand = await command({
    kind: 'LOAD_SCENARIO',
    scenarioId: 'SYNTHETIC-ARRIVAL-STAND-01',
  });
  assert.equal(stand.snapshot.durationTicks, 3600);
  let parked;
  for (let index = 0; index < 241; index++)
    parked = await command({ kind: 'STEP', ticks: 10 });
  assert.equal(parked.snapshot.state.aircraft.SIM101.phase, 'AT_STAND');
  const standReference = new SimulationEngine(
    createSyntheticArrivalToStandConfig(),
  );
  standReference.stepTicks(2410);
  assert.deepEqual(parked.snapshot.state, standReference.getState());
  assert.deepEqual(
    (await command({ kind: 'RESET' })).snapshot.state.reservations,
    {},
  );
  console.log(
    'Arrival scenarios verified; checking turnaround and pushback completion.',
  );
  const turnaround = await command({
    kind: 'LOAD_SCENARIO',
    scenarioId: 'SYNTHETIC-TURNAROUND-01',
  });
  assert.equal(turnaround.snapshot.durationTicks, 6000);
  let pushed;
  for (let index = 0; index < 440; index++)
    pushed = await command({ kind: 'STEP', ticks: 10 });
  const turnaroundReference = new SimulationEngine(
    createSyntheticTurnaroundConfig(),
  );
  turnaroundReference.stepTicks(4400);
  assert.equal(
    pushed.snapshot.state.aircraft.SIM101.pushbackStatus,
    'COMPLETE',
  );
  assert.deepEqual(pushed.snapshot.state, turnaroundReference.getState());
  const turnaroundReset = await command({ kind: 'RESET' });
  assert.equal(
    turnaroundReset.snapshot.state.aircraft.SIM101.turnaroundTasks,
    undefined,
  );
  assert.deepEqual(turnaroundReset.snapshot.state.reservations, {});
  const outbound = await command({
    kind: 'LOAD_SCENARIO',
    scenarioId: 'SYNTHETIC-TAXI-OUT-01',
  });
  assert.equal(outbound.snapshot.durationTicks, 9000);
  let held;
  for (let index = 0; index < 650; index++)
    held = await command({ kind: 'STEP', ticks: 10 });
  const outboundReference = new SimulationEngine(
    createSyntheticDepartureGroundConfig(),
  );
  outboundReference.stepTicks(6500);
  assert.equal(held.snapshot.state.aircraft.SIM101.phase, 'HOLD_SHORT');
  assert.deepEqual(held.snapshot.state, outboundReference.getState());
  const outboundReset = await command({ kind: 'RESET' });
  assert.equal(outboundReset.snapshot.state.tick, 0);
  assert.equal(
    outboundReset.snapshot.state.scenarioId,
    'SYNTHETIC-TAXI-OUT-01',
  );
  assert.deepEqual(outboundReset.snapshot.state.reservations, {});
  const departure = await command({
    kind: 'LOAD_SCENARIO',
    scenarioId: 'SYNTHETIC-DEPARTURE-01',
  });
  assert.equal(departure.snapshot.durationTicks, 9000);
  const departureReference = new SimulationEngine(
    createSyntheticDepartureConfig(),
  );
  let departed;
  for (let index = 0; index < 720; index++) {
    departed = await command({ kind: 'STEP', ticks: 10 });
    departureReference.stepTicks(10);
    if ([600, 635, 675, 690].includes(index + 1))
      assert.deepEqual(departed.snapshot.state, departureReference.getState());
  }
  assert.equal(departed.snapshot.state.aircraft.SIM101.phase, 'EXITED');
  assert.deepEqual(
    departed.snapshot.state.aircraft.SIM101.activeReservationIds,
    [],
  );
  assert.deepEqual(departed.snapshot.state, departureReference.getState());
  const departureReset = await command({ kind: 'RESET' });
  assert.equal(departureReset.snapshot.state.tick, 0);
  assert.equal(
    departureReset.snapshot.state.scenarioId,
    'SYNTHETIC-DEPARTURE-01',
  );
  assert.deepEqual(departureReset.snapshot.state.clearances, {});
  assert.deepEqual(departureReset.snapshot.state.reservations, {});
  console.log(
    'Built worker smoke check passed: clock controls, ten scenarios, multi-aircraft sequencing, manual requests, landing, parking, turnaround/pushback, taxi-out, lineup/takeoff/climb, and reset.',
  );
} finally {
  await replies.return();
  await worker.terminate();
}
