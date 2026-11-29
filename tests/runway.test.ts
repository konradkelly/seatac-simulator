import { describe, expect, it } from 'vitest';
import {
  SimulationEngine,
  RunwayCoordinator,
  createRunwayCrossingConfig,
  scheduleRunwayCrossingDemo,
} from '../packages/simulation/src/index.js';
import type { CrossingRequest } from '../packages/simulation/src/index.js';
import { DebugSimulationSession } from '../packages/simulation/src/debug-session.js';

const crossingRequest = (
  extra: Partial<CrossingRequest> = {},
): CrossingRequest => ({
  id: 'cross',
  aircraftId: 'SIM101',
  physicalRunwayId: 'DEMO-RWY',
  entryNodeId: 'CROSS-ENTRY',
  validForTicks: 1000,
  ...extra,
});
function demo(reverse = false): SimulationEngine {
  const config = createRunwayCrossingConfig();
  if (reverse) {
    config.runways!.directions = [...config.runways!.directions].reverse();
    config.surface!.edges = [...config.surface!.edges].reverse();
    config.conflictZones = [...config.conflictZones!].reverse();
  }
  const engine = new SimulationEngine(config);
  scheduleRunwayCrossingDemo(engine);
  return engine;
}

describe('physical runway ownership', () => {
  it('maps reciprocal directions to the same retained physical resource', () => {
    const engine = new SimulationEngine(createRunwayCrossingConfig());
    for (const [id, direction] of [
      ['A', 'DEMO-01'],
      ['B', 'DEMO-19'],
    ])
      engine.scheduleRunwayReservation(1, {
        id: id!,
        aircraftId: id!,
        runwayDirectionId: direction!,
        durationTicks: 10,
      });
    engine.scheduleResourceRelease(120, 'A');
    engine.stepTicks(119);
    const first = Object.values(engine.getState().reservations);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      aircraftId: 'A',
      resourceId: 'DEMO-RWY-PROTECTED',
      status: 'ACTIVE',
      endsTick: 11,
      releasePolicy: 'EXPLICIT',
    });
    engine.stepTicks(1);
    expect(
      Object.values(engine.getState().reservations).find(
        (item) => item.status === 'ACTIVE',
      ),
    ).toMatchObject({ aircraftId: 'B', resourceId: 'DEMO-RWY-PROTECTED' });
    expect(() =>
      engine.scheduleRunwayReservation(121, {
        id: 'bad',
        aircraftId: 'A',
        runwayDirectionId: 'unknown',
        durationTicks: 1,
      }),
    ).toThrow();
  });

  it.each([
    'direction',
    'reciprocal',
    'cross-edge',
    'conflict',
    'hold',
    'boundary',
    'scope',
    'controller',
    'route-turn',
  ] as const)('rejects invalid runway data: %s', (failure) => {
    const config = createRunwayCrossingConfig();
    if (failure === 'direction')
      config.runways!.directions = config.runways!.directions.slice(0, 1);
    if (failure === 'reciprocal')
      config.runways!.directions[1]!.headingTrueRad = 0;
    if (failure === 'cross-edge')
      config.runways!.crossings[0]!.edgeIds = ['missing'];
    if (failure === 'conflict')
      config.conflictZones = config.conflictZones!.map((zone) => ({
        ...zone,
        incompatibleWith: [],
      }));
    if (failure === 'hold') config.surface!.nodes[0]!.kind = 'WAYPOINT';
    if (failure === 'boundary') config.runways!.physicalRunways[0]!.widthM = 60;
    if (failure === 'scope') delete config.surface!.journeys[0]!.crossingId;
    if (failure === 'controller') delete config.runways;
    if (failure === 'route-turn') {
      const end = config.surface!.nodes[3]!;
      end.position = { eastM: 60, northM: 40, upM: 0 };
      const edge = config.surface!.edges[2]!;
      edge.centerline = [edge.centerline[0]!, end.position];
      edge.lengthM = 20 * Math.PI;
      edge.curve = {
        kind: 'CIRCULAR_ARC',
        center: { eastM: 20, northM: 40, upM: 0 },
        clockwise: false,
      };
    }
    expect(() => new SimulationEngine(config)).toThrow();
  });
});

describe('scoped runway crossing clearance', () => {
  it('holds short while booked, then atomically grants permission and both resources', () => {
    const engine = demo();
    engine.stepTicks(199);
    const held = engine.getState();
    expect(held.aircraft.SIM101!).toMatchObject({
      groundSpeedMps: 0,
      phase: 'HOLD_SHORT',
      waitReason: 'RUNWAY_CROSSING',
      pose: { position: { eastM: -60 } },
    });
    expect(Object.values(held.clearances).map((item) => item.action)).toEqual([
      'TAXI',
    ]);
    expect(
      Object.values(held.reservations).find((item) => item.status === 'ACTIVE')!
        .aircraftId,
    ).toBe('RUNWAY-OP');
    engine.stepTicks(1);
    const granted = engine.getState();
    const crossing = Object.values(granted.clearances).find(
      (item) => item.action === 'RUNWAY_CROSS',
    );
    expect(crossing).toMatchObject({
      aircraftId: 'SIM101',
      issuedBy: 'RUNWAY',
      resourceId: 'DEMO-RWY',
      locationNodeId: 'CROSS-ENTRY',
      status: 'ACTIVE',
      issuedTick: 200,
    });
    expect(
      Object.values(granted.reservations)
        .filter((item) => item.status === 'ACTIVE')
        .map((item) => item.resourceId)
        .sort(),
    ).toEqual(['DEMO-CROSSING', 'DEMO-RWY-PROTECTED']);
    expect(granted.aircraft.SIM101!.groundSpeedMps).toBeGreaterThan(0);
    expect(
      granted.events.filter((item) => item.type === 'RUNWAY_ENTRY'),
    ).toHaveLength(0);
  });

  it.each(['taxi', 'crossing'] as const)(
    'does not move without %s permission even on a free runway',
    (missing) => {
      const engine = new SimulationEngine(createRunwayCrossingConfig());
      if (missing !== 'taxi') engine.scheduleTaxiClearance(1, 'SIM101', 2000);
      if (missing !== 'crossing')
        engine.scheduleRunwayCrossing(1, crossingRequest());
      engine.stepTicks(600);
      expect(engine.getState().aircraft.SIM101!.pose.position.eastM).toBe(-60);
      expect(engine.getState().reservations).toEqual({});
      expect(
        Object.values(engine.getState().clearances).some(
          (item) => item.action === 'RUNWAY_CROSS',
        ),
      ).toBe(false);
    },
  );

  it.each([
    { physicalRunwayId: 'DEMO-01' },
    { entryNodeId: 'CROSS-EXIT' },
    { aircraftId: 'missing' },
    { validForTicks: 0 },
    { validForTicks: NaN },
  ])('rejects incorrect crossing scope %j before mutation', (extra) => {
    const engine = new SimulationEngine(createRunwayCrossingConfig());
    const initial = engine.getState();
    expect(() =>
      engine.scheduleRunwayCrossing(1, crossingRequest(extra)),
    ).toThrow();
    expect(engine.getState()).toEqual(initial);
  });

  it('expires an unanswered request and needs a new request after runway release', () => {
    const engine = new SimulationEngine(createRunwayCrossingConfig());
    engine.scheduleTaxiClearance(1, 'SIM101', 2000);
    engine.scheduleRunwayReservation(1, {
      id: 'occupied',
      aircraftId: 'OP',
      runwayDirectionId: 'DEMO-19',
      durationTicks: 10,
      priority: -1,
    });
    engine.scheduleRunwayCrossing(1, crossingRequest({ validForTicks: 250 }));
    engine.scheduleResourceRelease(300, 'occupied');
    engine.stepTicks(300);
    expect(engine.getState().aircraft.SIM101!.pose.position.eastM).toBe(-60);
    expect(
      engine
        .getState()
        .events.filter(
          (event) => event.type === 'RUNWAY_CROSSING_REQUEST_EXPIRED',
        ),
    ).toHaveLength(1);
    expect(() =>
      engine.scheduleRunwayCrossing(301, crossingRequest()),
    ).toThrow();
    engine.scheduleRunwayCrossing(301, crossingRequest({ id: 'replacement' }));
    engine.stepTicks(1);
    expect(engine.getState().aircraft.SIM101!.phase).toBe('TAXI_OUT');
  });

  it('never grants a permission window too short to finish the crossing route', () => {
    const engine = new SimulationEngine(createRunwayCrossingConfig());
    engine.scheduleTaxiClearance(1, 'SIM101', 2000);
    engine.scheduleRunwayCrossing(1, crossingRequest({ validForTicks: 10 }));
    engine.stepTicks(600);
    expect(engine.getState().aircraft.SIM101!.groundSpeedMps).toBe(0);
    expect(
      engine
        .getState()
        .events.some((item) => item.type === 'RUNWAY_CROSSING_CLEARED'),
    ).toBe(false);
  });

  it('checks aircraft, action, physical runway, entry location, and expiry independently', () => {
    const config = createRunwayCrossingConfig();
    const coordinator = new RunwayCoordinator(
      config.runways!,
      config.conflictZones!,
      config.surface!.nodes,
      config.surface!.edges,
    );
    const engine = demo();
    engine.stepTicks(200);
    const state = engine.getState();
    const aircraft = state.aircraft.SIM101!;
    expect(coordinator.hasClearance(state, aircraft, 'DEMO-CROSSING')).toBe(
      true,
    );
    const clearance = Object.values(state.clearances).find(
      (item) => item.action === 'RUNWAY_CROSS',
    )!;
    for (const change of [
      { resourceId: 'OTHER' },
      { locationNodeId: 'CROSS-EXIT' },
      { aircraftId: 'OTHER' },
      { action: 'TAKEOFF' as const },
      { issuedBy: 'GROUND' as const },
      { status: 'REVOKED' as const },
      { expiresTick: state.tick },
    ]) {
      const modified = structuredClone(state);
      Object.assign(modified.clearances[clearance.id]!, change);
      expect(
        coordinator.hasClearance(
          modified,
          modified.aircraft.SIM101!,
          'DEMO-CROSSING',
        ),
      ).toBe(false);
    }
  });

  it('logs nose entry and full-length vacating while protecting every occupied tick', () => {
    const engine = demo();
    let entryTick = 0,
      vacatedTick = 0;
    for (let tick = 1; tick <= 600; tick++) {
      engine.stepTicks(1);
      const state = engine.getState();
      const aircraft = state.aircraft.SIM101!;
      const x = aircraft.pose.position.eastM;
      const live = Object.values(state.reservations).filter(
        (item) =>
          item.status === 'ACTIVE' && item.resourceId === 'DEMO-RWY-PROTECTED',
      );
      expect(live.length).toBeLessThanOrEqual(1);
      if (x + 12 >= -20 && x - 12 <= 20) {
        expect(live[0]?.aircraftId).toBe('SIM101');
        expect(
          Object.values(state.clearances).some(
            (item) =>
              item.action === 'RUNWAY_CROSS' && item.status === 'ACTIVE',
          ),
        ).toBe(true);
      }
      if (
        state.events.some(
          (event) => event.type === 'RUNWAY_ENTRY' && event.tick === tick,
        )
      ) {
        expect(x).toBeLessThan(-20);
        expect(x + 12).toBeGreaterThanOrEqual(-20);
        entryTick = tick;
      }
      if (
        state.events.some(
          (event) => event.type === 'RUNWAY_VACATED' && event.tick === tick,
        )
      ) {
        expect(x - 12).toBeGreaterThan(20);
        vacatedTick = tick;
      }
      if (vacatedTick && tick < 416) expect(live[0]?.aircraftId).toBe('SIM101');
    }
    expect(entryTick).toBe(274);
    expect(vacatedTick).toBe(355);
    const final = engine.getState();
    expect(final.aircraft.SIM101!).toMatchObject({
      groundSpeedMps: 0,
      phase: 'HOLD_SHORT',
      pose: { position: { eastM: 60 } },
      activeClearanceIds: [],
      activeReservationIds: [],
    });
    expect(
      Object.values(final.clearances).every(
        (item) => item.status === 'COMPLETED',
      ),
    ).toBe(true);
    expect(
      Object.values(final.reservations).every(
        (item) => item.status === 'RELEASED',
      ),
    ).toBe(true);
  });

  it.each([1, 2, 5, 10] as const)(
    'replays identically at %sx with reversed source ordering',
    (rate) => {
      const expected = demo();
      expected.stepTicks(600);
      const actual = demo(true);
      actual.setRate(rate);
      actual.resume();
      for (let tick = 0; tick < 600 / rate; tick++) actual.advanceWallTime(100);
      expect(actual.getState()).toEqual(expected.getState());
    },
  );

  it('loads the runway scenario through the validated debug session and resets it', () => {
    const session = new DebugSimulationSession();
    expect(
      session.handle({
        kind: 'LOAD_SCENARIO',
        scenarioId: 'SYNTHETIC-RUNWAY-CROSSING-01',
      }).kind,
    ).toBe('SNAPSHOT');
    session.handle({ kind: 'SET_RATE', rate: 10 });
    session.handle({ kind: 'RESUME' });
    for (let tick = 0; tick < 60; tick++) session.pump(100);
    expect(
      session
        .snapshot()
        .state.events.filter((item) => item.type === 'RUNWAY_VACATED'),
    ).toHaveLength(1);
    session.handle({ kind: 'RESET' });
    expect(session.snapshot().state.scenarioId).toBe(
      'SYNTHETIC-RUNWAY-CROSSING-01',
    );
    expect(session.snapshot().state.tick).toBe(0);
    expect(session.snapshot().paused).toBe(true);
  });
});
