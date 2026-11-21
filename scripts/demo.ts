import { SimulationEngine } from '../packages/simulation/src/index.js';

const engine = new SimulationEngine({
  scenarioId: 'SYNTHETIC-RUNWAY-CONTENTION-01',
  airportDatasetId: 'synthetic-resources-only',
  seed: 20261109,
  conflictZones: [
    { id: 'DEMO_RUNWAY', kind: 'RUNWAY_PROTECTED', incompatibleWith: [] },
  ],
});
// Reverse submission order intentionally: stable aircraft ID breaks the tie.
for (const aircraftId of ['SIM202', 'SIM101']) {
  engine.scheduleResourceRequest(1, {
    id: `request-${aircraftId}`,
    aircraftId,
    resourceIds: ['DEMO_RUNWAY'],
    durationTicks: 100,
  });
}
engine.scheduleResourceRelease(20, 'request-SIM101');
engine.scheduleResourceRelease(40, 'request-SIM202');
engine.stepTicks(40);
console.log(
  'Synthetic runway resource demo; reservations only, no clearances or aircraft motion.',
);
for (const event of engine.getState().events) {
  console.log(
    `[tick ${event.tick}] ${event.aircraftId ?? '-'} ${event.type} ${event.reasonCode ?? ''}`.trim(),
  );
}
console.log(JSON.stringify(engine.getState(), null, 2));
