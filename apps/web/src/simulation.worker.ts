/// <reference lib="webworker" />
import { DebugSimulationSession } from '../../../packages/simulation/src/debug-session.js';
import type { SimulationResponse } from '../../../packages/shared/src/simulation-protocol.js';

const scope = self as DedicatedWorkerGlobalScope;
const session = new DebugSimulationSession('SYNTHETIC-TRAFFIC-01');
function send(response: SimulationResponse): void {
  scope.postMessage(response);
}
let lastTime = performance.now();
let lastTick = 0;
let paused = true;
scope.onmessage = (event: MessageEvent<unknown>) => {
  // Discard host time before a control command, especially reset/resume/step.
  lastTime = performance.now();
  const response = session.handle(event.data);
  if (response.kind === 'SNAPSHOT') {
    lastTick = response.snapshot.state.tick;
    paused = response.snapshot.paused;
  }
  send(response);
};
send({ kind: 'SNAPSHOT', snapshot: session.snapshot() });
setInterval(() => {
  const now = performance.now();
  if (paused) {
    lastTime = now;
    return;
  }
  try {
    const snapshot = session.pump(now - lastTime);
    paused = snapshot.paused;
    if (snapshot.state.tick !== lastTick || paused) {
      lastTick = snapshot.state.tick;
      send({ kind: 'SNAPSHOT', snapshot });
    }
  } catch (error) {
    session.handle({ kind: 'PAUSE' });
    paused = true;
    send({
      kind: 'ERROR',
      message: error instanceof Error ? error.message : 'Worker failed',
    });
  }
  lastTime = now;
}, 50);
