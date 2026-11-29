import { SimulationEngine } from '../packages/simulation/src/engine.js';
import {
  createSyntheticTurnaroundConfig,
  scheduleBusyPushbackCorridor,
  SYNTHETIC_TURNAROUND_DURATION_TICKS,
} from '../packages/simulation/src/synthetic-turnaround.js';

const engine = new SimulationEngine(createSyntheticTurnaroundConfig());
if (process.argv.includes('--corridor-busy'))
  scheduleBusyPushbackCorridor(engine);
engine.stepTicks(SYNTHETIC_TURNAROUND_DURATION_TICKS);
const state = engine.getState();
console.log(
  'Synthetic arrival, compressed service tasks, and protected pushback; not real KSEA operations.',
);
for (const event of state.events)
  console.log(
    `${(event.tick / 10).toFixed(1).padStart(6)}s ${event.type} ${event.aircraftId ?? ''} ${event.reasonCode ?? event.details?.taskLabel ?? event.resourceId ?? ''}`,
  );
console.log(JSON.stringify(state.aircraft, null, 2));
console.log(
  'Stopped taxi-ready. Corridor/lanes stay protected pending a future taxi-out controller.',
);
