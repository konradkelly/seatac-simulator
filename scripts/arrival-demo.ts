import { SimulationEngine } from '../packages/simulation/src/engine.js';
import {
  createSyntheticArrivalConfig,
  SYNTHETIC_ARRIVAL_DURATION_TICKS,
} from '../packages/simulation/src/synthetic-arrival.js';
import { mpsToKnots } from '../packages/shared/src/units.js';

const engine = new SimulationEngine(createSyntheticArrivalConfig());
if (process.argv.includes('--blocked'))
  engine.scheduleRunwayReservation(1, {
    id: 'blocked',
    aircraftId: 'RUNWAY-OP',
    runwayDirectionId: 'DEMO-01',
    durationTicks: SYNTHETIC_ARRIVAL_DURATION_TICKS,
    priority: -10,
  });
console.log(
  `Synthetic narrowbody: ${mpsToKnots(engine.getState().aircraft.SIM101!.groundSpeedMps).toFixed(0)} kt approach, 3,000m fictional runway, no wind.`,
);
engine.stepTicks(SYNTHETIC_ARRIVAL_DURATION_TICKS);
console.log(
  'Synthetic arrival slice: modeled approach, landing, rollout and runway exit; no stand arrival yet.',
);
for (const event of engine.getState().events)
  console.log(
    `${(event.tick / 10).toFixed(1)}s ${event.aircraftId} ${event.type}`,
  );
console.log(JSON.stringify(engine.getState().aircraft.SIM101, null, 2));
