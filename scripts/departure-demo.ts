import { SimulationEngine } from '../packages/simulation/src/engine.js';
import {
  createSyntheticDepartureConfig,
  scheduleBusyDepartureRunway,
  SYNTHETIC_DEPARTURE_DURATION_TICKS,
} from '../packages/simulation/src/synthetic-departure.js';

const config = createSyntheticDepartureConfig();
if (process.argv.includes('--hold-takeoff'))
  config.departure!.takeoffEnabled = false;
const engine = new SimulationEngine(config);
if (process.argv.includes('--runway-busy')) scheduleBusyDepartureRunway(engine);
engine.stepTicks(SYNTHETIC_DEPARTURE_DURATION_TICKS);
const state = engine.getState(),
  aircraft = state.aircraft.SIM101!;
console.log(
  'Synthetic arrival through departure. Fictional geometry and performance; still air.',
);
for (const event of state.events.filter((event) => event.tick >= 5953))
  console.log(
    `${(event.tick / 10).toFixed(1).padStart(6)}s ${event.type} ${event.aircraftId ?? ''} ${event.reasonCode ?? event.resourceId ?? ''}`,
  );
console.log(
  JSON.stringify(
    {
      phase: aircraft.phase,
      pose: aircraft.pose,
      speedMps: aircraft.groundSpeedMps,
      verticalSpeedMps: aircraft.verticalSpeedMps,
      waitReason: aircraft.waitReason,
      reservations: aircraft.activeReservationIds.map(
        (id) => state.reservations[id]!.resourceId,
      ),
      clearances: aircraft.activeClearanceIds.map(
        (id) => state.clearances[id]!.action,
      ),
    },
    null,
    2,
  ),
);
