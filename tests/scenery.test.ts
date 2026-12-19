import { describe, expect, it } from 'vitest';
import {
  layoutScenery,
  pavementPoints,
  runwayClearanceM,
} from '../apps/web/src/scenery-layout.js';
import { gearDown } from '../apps/web/src/presentation.js';
import {
  debugScenarioOptions,
  getDebugScenario,
} from '../packages/simulation/src/debug-scenarios.js';
import { SimulationEngine } from '../packages/simulation/src/engine.js';

describe('decorative scenery', () => {
  it.each(debugScenarioOptions.map((option) => option.id))(
    'keeps trees and buildings off the pavement in %s',
    (id) => {
      const { config } = getDebugScenario(id);
      const { trees, terminal } = layoutScenery(config);
      const pavement = pavementPoints(config);
      expect(pavement.length).toBeGreaterThan(0);
      expect(trees.length).toBeGreaterThan(50);
      // Half a 36m wingspan beyond a centerline, plus room for the tree itself.
      const nearestTree = Math.min(
        ...trees.map((tree) =>
          Math.min(
            ...pavement.map((p) => Math.hypot(p.x - tree.x, p.z - tree.z)),
          ),
        ),
      );
      expect(nearestTree).toBeGreaterThan(40);
      for (const tree of trees)
        expect(runwayClearanceM(config, tree.x, tree.z)).toBeGreaterThan(40);
      if (!terminal) return;
      const { building, tower, hangar, carPark, road } = terminal;
      for (const box of [building, tower, hangar, carPark, road]) {
        const nearest = Math.min(
          ...pavement.map((p) =>
            Math.hypot(
              Math.max(0, Math.abs(p.x - box.x) - box.widthM / 2),
              Math.max(0, Math.abs(p.z - box.z) - box.depthM / 2),
            ),
          ),
        );
        expect(nearest).toBeGreaterThan(25);
        expect(
          runwayClearanceM(config, box.x + box.widthM / 2, box.z),
        ).toBeGreaterThan(100);
      }
    },
  );

  it('places the same scenery every time', () => {
    const { config } = getDebugScenario('SYNTHETIC-TRAFFIC-01');
    expect(layoutScenery(config)).toEqual(layoutScenery(config));
  });

  it('keeps the wheels down whenever an aircraft is on or near the ground', () => {
    const { config, durationTicks } = getDebugScenario(
      'SYNTHETIC-DEPARTURE-01',
    );
    const engine = new SimulationEngine(config);
    const seen = { climbUp: false, touchdownDown: false };
    for (let tick = 0; tick < durationTicks; tick += 10) {
      engine.stepTicks(10);
      const aircraft = engine.getState().aircraft.SIM101;
      if (!aircraft || aircraft.phase === 'EXITED') continue;
      if (aircraft.pose.position.upM < 10) {
        expect(gearDown(aircraft)).toBe(true);
        if (aircraft.phase === 'ROLLOUT') seen.touchdownDown = true;
      }
      if (aircraft.phase === 'INITIAL_CLIMB' && !gearDown(aircraft))
        seen.climbUp = true;
    }
    expect(seen).toEqual({ climbUp: true, touchdownDown: true });
  });
});
