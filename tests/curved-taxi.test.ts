import { describe, expect, it } from 'vitest';
import {
  SimulationEngine,
  TaxiPath,
  createCurvedSurfaceConfig,
  describeTaxiEdge,
  sampleTaxiLeg,
} from '../packages/simulation/src/index.js';
import { headingDifference } from '../packages/simulation/src/taxi-path.js';
import { DebugSimulationSession } from '../packages/simulation/src/debug-session.js';
import type { TaxiEdge } from '../src/contracts.js';

function quarterArc(clockwise: boolean): TaxiEdge {
  return {
    id: 'arc',
    fromNodeId: 'start',
    toNodeId: 'end',
    centerline: [
      { eastM: 40, northM: 0, upM: 0 },
      { eastM: 0, northM: clockwise ? -40 : 40, upM: 0 },
    ],
    curve: {
      kind: 'CIRCULAR_ARC',
      center: { eastM: 0, northM: 0, upM: 0 },
      clockwise,
    },
    lengthM: 20 * Math.PI,
    maxGroundSpeedMps: 8,
    controlDomain: 'GROUND',
    conflictZoneIds: [],
    enabled: true,
  };
}
function curvedEngine(reverse = false): SimulationEngine {
  const config = createCurvedSurfaceConfig();
  if (reverse) {
    config.surface!.journeys = [...config.surface!.journeys].reverse();
    config.surface!.edges = [...config.surface!.edges].reverse();
  }
  const engine = new SimulationEngine(config);
  for (const id of reverse ? ['SIM202', 'SIM101'] : ['SIM101', 'SIM202'])
    engine.scheduleTaxiClearance(10, id, 2000);
  return engine;
}

describe('analytic taxi curves', () => {
  it.each([false, true])(
    'samples a true quarter circle with tangent headings (clockwise=%s)',
    (clockwise) => {
      const edge = quarterArc(clockwise);
      const leg = describeTaxiEdge(edge);
      expect(leg.lengthM).toBeCloseTo(20 * Math.PI);
      const middle = sampleTaxiLeg(leg, leg.lengthM / 2);
      expect(middle.position.eastM).toBeCloseTo(40 / Math.sqrt(2));
      expect(middle.position.northM).toBeCloseTo(
        ((clockwise ? -1 : 1) * 40) / Math.sqrt(2),
      );
      expect(sampleTaxiLeg(leg, 0).headingTrueRad).toBeCloseTo(
        clockwise ? Math.PI : 0,
      );
      expect(sampleTaxiLeg(leg, leg.lengthM).headingTrueRad).toBeCloseTo(
        (3 * Math.PI) / 2,
      );
      expect(sampleTaxiLeg(leg, leg.lengthM).position).toEqual(
        edge.centerline.at(-1),
      );
    },
  );

  it('handles headings across north and rejects non-tangent joins', () => {
    const edge = quarterArc(false);
    const leg = describeTaxiEdge(edge);
    const start = sampleTaxiLeg(leg, 0).headingTrueRad;
    const next = sampleTaxiLeg(leg, 0.1).headingTrueRad;
    expect(Math.abs(headingDifference(next, start))).toBeCloseTo(0.1 / 40);
    const config = createCurvedSurfaceConfig();
    const route = config.surface!.edges.filter((item) =>
      item.id.startsWith('EAST'),
    );
    expect(new TaxiPath(route).sample(120).edgeIndex).toBe(2);
    const last = route.at(-1)!;
    last.centerline = [last.centerline[0]!, { eastM: 100, northM: 40, upM: 0 }];
    expect(() => new TaxiPath(route)).toThrow('tangent-continuous');
  });

  it.each(['radius', 'slope', 'center', 'samples', 'reverse', 'zero'] as const)(
    'rejects invalid curve %s',
    (failure) => {
      const edge = quarterArc(false);
      if (failure === 'radius')
        edge.centerline = [
          edge.centerline[0]!,
          { eastM: 0, northM: 50, upM: 0 },
        ];
      if (failure === 'slope') edge.centerline[1]!.upM = 1;
      if (failure === 'center') edge.curve!.center.eastM = NaN;
      if (failure === 'samples')
        edge.centerline = [
          edge.centerline[0]!,
          { eastM: 20, northM: 20, upM: 0 },
          edge.centerline[1]!,
        ];
      if (failure === 'reverse') edge.curve!.clockwise = true;
      if (failure === 'zero')
        edge.centerline = [edge.centerline[0]!, edge.centerline[0]!];
      expect(() => describeTaxiEdge(edge)).toThrow();
    },
  );

  it('clamps finite path distances and rejects non-finite input', () => {
    const path = new TaxiPath([quarterArc(false)]);
    expect(path.sample(-10).position).toEqual({ eastM: 40, northM: 0, upM: 0 });
    expect(path.sample(10000).position).toEqual({
      eastM: 0,
      northM: 40,
      upM: 0,
    });
    expect(() => path.sample(NaN)).toThrow();
  });
});

describe('curved surface operations', () => {
  it('follows tangent-continuous curves within speed, acceleration, yaw, and separation bounds', () => {
    const engine = curvedEngine();
    const config = createCurvedSurfaceConfig();
    const firstPath = new TaxiPath(
      config.surface!.edges.filter((edge) => edge.id.startsWith('EAST')),
    );
    let previous = engine.getState();
    let curveSamples = 0;
    for (let tick = 1; tick <= 1200; tick++) {
      engine.stepTicks(1);
      const state = engine.getState();
      expect(
        Object.values(state.reservations).filter(
          (item) => item.status === 'ACTIVE',
        ).length,
      ).toBeLessThanOrEqual(1);
      const a = state.aircraft.SIM101!;
      const b = state.aircraft.SIM202!;
      // Bounding circles cover both rectangular aircraft footprints in this fixture.
      expect(
        Math.hypot(
          a.pose.position.eastM - b.pose.position.eastM,
          a.pose.position.northM - b.pose.position.northM,
        ),
      ).toBeGreaterThan(2 * Math.hypot(12, 10));
      for (const aircraft of [a, b]) {
        const prior = previous.aircraft[aircraft.id]!;
        expect(aircraft.groundSpeedMps).toBeLessThanOrEqual(
          Math.sqrt(0.8 * 40) + 1e-9,
        );
        expect(
          aircraft.groundSpeedMps - prior.groundSpeedMps,
        ).toBeLessThanOrEqual(0.1 + 1e-9);
        expect(
          prior.groundSpeedMps - aircraft.groundSpeedMps,
        ).toBeLessThanOrEqual(0.15 + 1e-9);
        expect(
          Math.hypot(
            aircraft.pose.position.eastM - prior.pose.position.eastM,
            aircraft.pose.position.northM - prior.pose.position.northM,
          ),
        ).toBeLessThanOrEqual(Math.sqrt(32) * 0.1 + 1e-9);
        expect(
          Math.abs(
            headingDifference(
              aircraft.pose.headingTrueRad,
              prior.pose.headingTrueRad,
            ),
          ),
        ).toBeLessThanOrEqual((Math.sqrt(32) / 40) * 0.1 + 1e-9);
        if (aircraft.phase === 'TAXI_OUT')
          expect(aircraft.activeClearanceIds).toHaveLength(1);
        if (aircraft.activeRouteCursor === 2) {
          const center =
            aircraft.id === 'SIM101'
              ? { eastM: 20, northM: 40 }
              : { eastM: -40, northM: 20 };
          expect(
            Math.hypot(
              aircraft.pose.position.eastM - center.eastM,
              aircraft.pose.position.northM - center.northM,
            ),
          ).toBeCloseTo(40, 7);
          expect(aircraft.groundSpeedMps ** 2 / 40).toBeLessThanOrEqual(
            0.8 + 1e-9,
          );
          curveSamples++;
        }
      }
      previous = state;
    }
    expect(curveSamples).toBeGreaterThan(100);
    const final = engine.getState();
    expect(final.aircraft.SIM101!.pose.position).toEqual(
      firstPath.sample(firstPath.lengthM).position,
    );
    expect(final.aircraft.SIM202!.pose.position).toEqual({
      eastM: -100,
      northM: 60,
      upM: 0,
    });
    expect(final.aircraft.SIM101!.pose.headingTrueRad).toBeCloseTo(0);
    expect(final.aircraft.SIM202!.pose.headingTrueRad).toBeCloseTo(
      (3 * Math.PI) / 2,
    );
    expect(
      Object.values(final.aircraft).every(
        (item) => item.groundSpeedMps === 0 && item.phase === 'HOLD_SHORT',
      ),
    ).toBe(true);
    expect(
      final.events.filter((item) => item.type === 'TAXI_ROUTE_COMPLETED'),
    ).toHaveLength(2);
  });

  it('holds aircraft that cannot fit the real curve radius and rejects missing performance limits', () => {
    const config = createCurvedSurfaceConfig();
    config.surface!.aircraftTypes[0]!.minGroundTurnRadiusM = 50;
    const engine = new SimulationEngine(config);
    engine.stepTicks(10);
    expect(engine.getState().aircraft.SIM101!.waitReason).toBe(
      'ROUTE_UNAVAILABLE',
    );
    const missing = createCurvedSurfaceConfig();
    delete missing.surface!.aircraftTypes[0]!.maxTaxiLateralAccelerationMps2;
    expect(() => new SimulationEngine(missing)).toThrow('lateral acceleration');
  });

  it.each([1, 2, 5, 10] as const)(
    'replays the complete curved case at %sx with reversed inputs',
    (rate) => {
      const expected = curvedEngine();
      expected.stepTicks(1200);
      const actual = curvedEngine(true);
      actual.setRate(rate);
      actual.resume();
      for (let index = 0; index < 1200 / rate; index++)
        actual.advanceWallTime(100);
      expect(actual.getState()).toEqual(expected.getState());
    },
  );

  it('loads scenarios atomically, resets the chosen case, and enforces its duration', () => {
    const session = new DebugSimulationSession();
    const oldRun = session.snapshot().runId;
    expect(
      session.handle({ kind: 'LOAD_SCENARIO', scenarioId: 'unknown' }).kind,
    ).toBe('ERROR');
    expect(session.snapshot().runId).toBe(oldRun);
    const loaded = session.handle({
      kind: 'LOAD_SCENARIO',
      scenarioId: 'SYNTHETIC-CURVED-TAXI-01',
    });
    expect(loaded.kind).toBe('SNAPSHOT');
    expect(session.snapshot().durationTicks).toBe(1200);
    session.handle({ kind: 'SET_RATE', rate: 10 });
    session.handle({ kind: 'RESUME' });
    for (let index = 0; index < 120; index++) session.pump(100);
    expect(session.snapshot().completed).toBe(true);
    expect(
      session
        .snapshot()
        .state.events.filter((event) => event.type === 'TAXI_ROUTE_COMPLETED'),
    ).toHaveLength(2);
    session.handle({ kind: 'RESET' });
    expect(session.snapshot().state.scenarioId).toBe(
      'SYNTHETIC-CURVED-TAXI-01',
    );
    expect(session.snapshot().state.tick).toBe(0);
    expect(session.snapshot().paused).toBe(true);
    expect(session.snapshot().rate).toBe(1);
  });
});
