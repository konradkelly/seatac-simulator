import { SimulationEngine } from '../packages/simulation/src/engine.js';
import {
  createSyntheticArrivalToStandConfig,
  SYNTHETIC_STAND_DURATION_TICKS,
} from '../packages/simulation/src/synthetic-arrival-stand.js';

const config = createSyntheticArrivalToStandConfig();
const engine = new SimulationEngine(config);
if (process.argv.includes('--stand-busy')) {
  engine.scheduleResourceRequest(1, {
    id: 'stand-occupied',
    aircraftId: 'STAND-OP',
    resourceIds: [config.arrivalGround!.stand.clearanceZoneId],
    durationTicks: SYNTHETIC_STAND_DURATION_TICKS,
    retainUntilReleased: true,
  });
  engine.scheduleResourceRelease(1800, 'stand-occupied');
}
engine.stepTicks(SYNTHETIC_STAND_DURATION_TICKS);
console.log(
  'Synthetic 140 kt arrival to stand: ground/ramp handoffs and retained parked-stand occupancy.',
);
for (const event of engine.getState().events)
  console.log(
    `${(event.tick / 10).toFixed(1)}s ${event.aircraftId} ${event.type} ${event.resourceId ?? event.reasonCode ?? ''}`,
  );
console.log(JSON.stringify(engine.getState().aircraft.SIM101, null, 2));
