import { SimulationEngine } from '../packages/simulation/src/engine.js';
import {
  createSyntheticDepartureGroundConfig,
  scheduleBusyDepartureLane,
  SYNTHETIC_TAXI_OUT_DURATION_TICKS,
} from '../packages/simulation/src/synthetic-departure-ground.js';

const engine = new SimulationEngine(createSyntheticDepartureGroundConfig());
if (process.argv.includes('--lane-busy')) scheduleBusyDepartureLane(engine);
engine.stepTicks(SYNTHETIC_TAXI_OUT_DURATION_TICKS);
const state = engine.getState();
console.log(
  'Synthetic arrival, turnaround, pushback and taxi-out. Fictional geometry and performance.',
);
for (const event of state.events.filter((event) => event.tick >= 4108))
  console.log(
    `${(event.tick / 10).toFixed(1).padStart(6)}s ${event.type} ${event.aircraftId ?? ''} ${event.reasonCode ?? event.resourceId ?? ''}`,
  );
const aircraft = state.aircraft.SIM101!;
console.log(
  JSON.stringify(
    {
      phase: aircraft.phase,
      pose: aircraft.pose,
      speedMps: aircraft.groundSpeedMps,
      waitReason: aircraft.waitReason,
      reservations: aircraft.activeReservationIds.map(
        (id) => state.reservations[id]!.resourceId,
      ),
    },
    null,
    2,
  ),
);
console.log(
  'Stopped outside the physical runway. Line-up and takeoff are not authorized or modeled by this slice.',
);
