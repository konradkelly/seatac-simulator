import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { fitCamera, sceneExtent } from '../apps/web/src/camera-framing.js';
import {
  flightProgress,
  getRoster,
  resourceLabel,
} from '../apps/web/src/presentation.js';
import {
  debugScenarioOptions,
  getDebugScenario,
} from '../packages/simulation/src/debug-scenarios.js';
import { getFlights } from '../packages/simulation/src/flights.js';

describe('browser presentation helpers', () => {
  it.each(debugScenarioOptions.map((option) => option.id))(
    'frames all of %s inside the usable part of wide and tall windows',
    (id) => {
      const extent = sceneExtent(getDebugScenario(id).config);
      const usable = { width: 0.6, height: 0.62 };
      for (const aspect of [16 / 9, 390 / 844]) {
        const camera = new PerspectiveCamera(47, aspect, 2, 90000);
        for (const points of [extent.everything, extent.airport]) {
          const { position, target } = fitCamera(
            points,
            new Vector3(-0.8, 0.5, 0.33),
            (47 * Math.PI) / 180,
            aspect,
            usable,
          );
          camera.position.copy(position);
          camera.lookAt(target);
          camera.updateMatrixWorld();
          for (const point of points) {
            const seen = point.clone().project(camera);
            expect(Math.abs(seen.x)).toBeLessThanOrEqual(usable.width + 1e-6);
            expect(Math.abs(seen.y)).toBeLessThanOrEqual(usable.height + 1e-6);
            expect(seen.z).toBeLessThan(1);
          }
        }
      }
    },
  );

  it('lists expected flights in entry order with distinct colors', () => {
    const roster = getRoster(getDebugScenario('SYNTHETIC-TRAFFIC-01').config);
    expect(roster.map((item) => [item.id, item.entryTick])).toEqual([
      ['SIM101', 0],
      ['SIM202', 750],
      ['SIM303', 4200],
    ]);
    expect(new Set(roster.map((item) => item.color)).size).toBe(3);
  });

  it('shows only the stages a scenario models', () => {
    const progress = (id: Parameters<typeof getDebugScenario>[0]) =>
      flightProgress(getFlights(getDebugScenario(id).config)[0]!, 'EXITED');
    expect(progress('SYNTHETIC-ARRIVAL-01').labels).toHaveLength(3);
    expect(progress('SYNTHETIC-TRAFFIC-01')).toMatchObject({ current: 6 });
  });

  it('names every resource in the traffic scenario in plain words', () => {
    const { config } = getDebugScenario('SYNTHETIC-TRAFFIC-01');
    for (const zone of config.conflictZones ?? [])
      expect(resourceLabel(zone.id, config.runways)).not.toBe(zone.id);
  });
});
