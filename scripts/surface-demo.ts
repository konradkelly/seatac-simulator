import {
  SimulationEngine,
  getDebugScenario,
  scheduleRunwayCrossingDemo,
} from '../packages/simulation/src/index.js';
import { mpsToKnots } from '../packages/shared/src/units.js';

const scenario = getDebugScenario(
  process.argv.includes('--runway')
    ? 'SYNTHETIC-RUNWAY-CROSSING-01'
    : process.argv.includes('--curved')
      ? 'SYNTHETIC-CURVED-TAXI-01'
      : 'SYNTHETIC-TAXI-01',
);
const engine = new SimulationEngine(scenario.config);
// A route and reservation cannot substitute for clearance from ground control.
if (scenario.config.runways) scheduleRunwayCrossingDemo(engine);
else
  for (const journey of scenario.config.surface!.journeys)
    engine.scheduleTaxiClearance(10, journey.aircraftId, 2000);
engine.stepTicks(scenario.durationTicks);
console.log(
  `${scenario.title}. Synthetic geometry and modeled taxi performance; no real SEA geometry.`,
);
for (const event of engine.getState().events)
  console.log(
    `[${(event.tick * 0.1).toFixed(1)}s | tick ${event.tick}] ${event.aircraftId ?? '-'} ${event.type} ${event.reasonCode ?? ''}`.trim(),
  );
for (const aircraft of Object.values(engine.getState().aircraft))
  console.log(
    `${aircraft.callsign}: ${aircraft.phase}, ${mpsToKnots(aircraft.groundSpeedMps).toFixed(1)} kt, ENU ${JSON.stringify(aircraft.pose.position)}, waiting for ${aircraft.waitReason}`,
  );
