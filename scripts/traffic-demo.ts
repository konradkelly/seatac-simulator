import { SimulationEngine } from '../packages/simulation/src/engine.js';
import {
  createSyntheticTrafficConfig,
  SYNTHETIC_TRAFFIC_DURATION_TICKS,
} from '../packages/simulation/src/synthetic-traffic.js';

const milestones = new Set([
  'ARRIVAL_ENTERED',
  'ARRIVAL_ENTRY_DELAYED',
  'ARRIVAL_HOLDING_STARTED',
  'ARRIVAL_HOLDING_COMPLETED',
  'AIRCRAFT_HOLDING',
  'LANDING_CLEARED',
  'TOUCHDOWN',
  'ARRIVAL_SLICE_COMPLETED',
  'AIRCRAFT_PARKED',
  'PUSHBACK_STARTED',
  'DEPARTURE_HOLD_SHORT',
  'DEPARTURE_RUNWAY_WAITING',
  'TAKEOFF_CLEARED',
  'DEPARTURE_EXITED',
]);
const engine = new SimulationEngine(createSyntheticTrafficConfig());
engine.stepTicks(SYNTHETIC_TRAFFIC_DURATION_TICKS);
const state = engine.getState();
console.log(
  'Three synthetic flights sharing a runway, taxi lanes, and two stands. Fictional geometry and performance.',
);
for (const event of state.events)
  if (milestones.has(event.type))
    console.log(
      `${(event.tick / 10).toFixed(1).padStart(7)}s ${event.aircraftId} ${event.type} ${event.reasonCode ?? event.resourceId ?? ''}`,
    );
console.log(
  JSON.stringify(
    Object.values(state.aircraft).map(({ id, phase, waitReason }) => ({
      id,
      phase,
      waitReason,
    })),
  ),
);
