import {
  SimulationEngine,
  createSyntheticSurfaceConfig,
} from '../packages/simulation/src/index.js';

const engine = new SimulationEngine(createSyntheticSurfaceConfig());
// A route and reservation cannot substitute for clearance from ground control.
engine.scheduleTaxiClearance(10, 'SIM101', 2000);
engine.scheduleTaxiClearance(10, 'SIM202', 2000);
engine.stepTicks(600);
console.log(
  'Synthetic taxi intersection demo. Simplified straight-line motion; no real SEA geometry.',
);
for (const event of engine.getState().events)
  console.log(
    `[${(event.tick * 0.1).toFixed(1)}s | tick ${event.tick}] ${event.aircraftId ?? '-'} ${event.type} ${event.reasonCode ?? ''}`.trim(),
  );
for (const aircraft of Object.values(engine.getState().aircraft))
  console.log(
    `${aircraft.callsign}: ${aircraft.phase}, ${aircraft.groundSpeedMps.toFixed(1)} m/s, ENU ${JSON.stringify(aircraft.pose.position)}, waiting for ${aircraft.waitReason}`,
  );
