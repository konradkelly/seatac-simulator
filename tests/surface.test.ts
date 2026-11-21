import { describe, expect, it } from 'vitest';
import {
  SimulationEngine,
  TaxiGraph,
  ResourceArbiter,
  createSyntheticSurfaceConfig,
  createTaxiMotionProfile,
  sampleTaxiMotion,
  transitionSurfacePhase,
} from '../packages/simulation/src/index.js';

function movingEngine(reverse = false): SimulationEngine {
  const config = createSyntheticSurfaceConfig();
  if (reverse) {
    config.surface!.journeys = [...config.surface!.journeys].reverse();
    config.surface!.nodes = [...config.surface!.nodes].reverse();
    config.surface!.edges = [...config.surface!.edges].reverse();
  }
  const engine = new SimulationEngine(config);
  for (const id of reverse ? ['SIM202', 'SIM101'] : ['SIM101', 'SIM202'])
    engine.scheduleTaxiClearance(10, id, 2000);
  return engine;
}

describe('synthetic graph and route validation', () => {
  it('finds connected directed routes, never invents a disconnected or reverse route', () => {
    const config = createSyntheticSurfaceConfig();
    const scenario = config.surface!;
    const graph = new TaxiGraph(
      scenario.nodes,
      scenario.edges,
      config.conflictZones!,
    );
    const type = scenario.aircraftTypes[0]!;
    expect(
      graph.findRoute('EAST-0', 'EAST-3', type)?.map((edge) => edge.id),
    ).toEqual(['EAST-edge-0', 'EAST-edge-1', 'EAST-edge-2']);
    expect(graph.findRoute('EAST-3', 'EAST-0', type)).toBeUndefined();
    expect(graph.findRoute('EAST-0', 'NORTH-3', type)).toBeUndefined();
  });

  it('filters disabled and undersized edges and holds when no route exists', () => {
    for (const change of ['disabled', 'wingspan', 'turn'] as const) {
      const config = createSyntheticSurfaceConfig();
      const edge = config.surface!.edges[1]!;
      if (change === 'disabled') edge.enabled = false;
      if (change === 'wingspan') edge.maxWingspanM = 1;
      if (change === 'turn') edge.minTurnRadiusM = 1;
      const engine = new SimulationEngine(config);
      engine.scheduleTaxiClearance(1, 'SIM101', 2000);
      engine.stepTicks(600);
      const aircraft = engine.getState().aircraft.SIM101!;
      expect(aircraft.pose.position.eastM).toBe(-80);
      expect(aircraft.waitReason).toBe('ROUTE_UNAVAILABLE');
      expect(
        engine
          .getState()
          .events.some((event) => event.type === 'TAXI_CLEARANCE_REJECTED'),
      ).toBe(true);
    }
  });

  it.each([
    'missing-node',
    'length',
    'endpoint',
    'speed',
    'zone',
    'duplicate',
    'nonfinite',
    'runway',
    'ramp',
    'short-margin',
    'curved',
  ] as const)('rejects corrupt or unsupported geometry: %s', (change) => {
    const config = createSyntheticSurfaceConfig();
    const scenario = config.surface!;
    const edge = scenario.edges[1]!;
    if (change === 'missing-node') edge.toNodeId = 'missing';
    if (change === 'length') edge.lengthM = 1000;
    if (change === 'endpoint')
      edge.centerline = [
        { eastM: 999, northM: 0, upM: 0 },
        edge.centerline[1]!,
      ];
    if (change === 'speed') edge.maxGroundSpeedMps = 0;
    if (change === 'zone') edge.conflictZoneIds = ['missing'];
    if (change === 'duplicate') edge.id = scenario.edges[0]!.id;
    if (change === 'nonfinite') scenario.nodes[0]!.position.eastM = NaN;
    if (change === 'runway')
      config.conflictZones![0]!.kind = 'RUNWAY_PROTECTED';
    if (change === 'ramp') edge.controlDomain = 'RAMP';
    if (change === 'short-margin') scenario.aircraftTypes[0]!.lengthM = 200;
    if (change === 'curved') {
      const point = { eastM: 0, northM: 20, upM: 0 };
      edge.centerline = [edge.centerline[0]!, point, edge.centerline[1]!];
      edge.lengthM = 2 * Math.hypot(20, 20);
    }
    expect(() => new SimulationEngine(config)).toThrow();
  });
});

describe('straight taxi motion profiles', () => {
  it.each([1, 160])(
    'respects speed, acceleration, braking, and final stop over %s metres',
    (lengthM) => {
      const profile = createTaxiMotionProfile(lengthM, 8, 1, 1.5);
      let previous = { distanceM: 0, speedMps: 0 };
      for (
        let tick = 1;
        tick <= Math.ceil(profile.durationSeconds / 0.1);
        tick++
      ) {
        const current = sampleTaxiMotion(profile, tick * 0.1);
        expect(current.speedMps).toBeGreaterThanOrEqual(0);
        expect(current.speedMps).toBeLessThanOrEqual(8 + 1e-9);
        expect(current.speedMps - previous.speedMps).toBeLessThanOrEqual(
          0.1 + 1e-9,
        );
        expect(previous.speedMps - current.speedMps).toBeLessThanOrEqual(
          0.15 + 1e-9,
        );
        expect(current.distanceM).toBeGreaterThanOrEqual(previous.distanceM);
        expect(current.distanceM - previous.distanceM).toBeLessThanOrEqual(
          0.8 + 1e-9,
        );
        previous = current;
      }
      expect(previous).toEqual({ distanceM: lengthM, speedMps: 0 });
    },
  );

  it('rejects invalid performance inputs and times', () => {
    expect(() => createTaxiMotionProfile(100, 0, 1, 1)).toThrow();
    expect(() => createTaxiMotionProfile(Infinity, 8, 1, 1)).toThrow();
    expect(() =>
      sampleTaxiMotion(createTaxiMotionProfile(100, 8, 1, 1), -1),
    ).toThrow();
  });
});

describe('guarded surface engine', () => {
  it('remains stopped without clearance even with an assigned route', () => {
    const engine = new SimulationEngine(createSyntheticSurfaceConfig());
    engine.stepTicks(100);
    expect(Object.keys(engine.getState().routes)).toHaveLength(2);
    expect(engine.getState().reservations).toEqual({});
    for (const aircraft of Object.values(engine.getState().aircraft)) {
      expect(aircraft.groundSpeedMps).toBe(0);
      expect(aircraft.phase).toBe('HOLD_SHORT');
      expect(aircraft.waitReason).toBe('CLEARANCE_REQUIRED');
    }
    expect(engine.getState().aircraft.SIM101!.pose.position.eastM).toBe(-80);
  });

  it('requires enough clearance time to complete motion, and expires short clearances', () => {
    const engine = new SimulationEngine(createSyntheticSurfaceConfig());
    engine.scheduleTaxiClearance(1, 'SIM101', 10);
    engine.stepTicks(10);
    expect(engine.getState().aircraft.SIM101!.groundSpeedMps).toBe(0);
    engine.scheduleTaxiClearance(11, 'SIM101', 1000);
    engine.stepTicks(1);
    expect(Object.values(engine.getState().clearances)[0]!.status).toBe(
      'EXPIRED',
    );
    expect(engine.getState().aircraft.SIM101!.phase).toBe('TAXI_OUT');
  });

  it('waits for another reservation even with clearance, then moves after expiry', () => {
    const engine = new SimulationEngine(createSyntheticSurfaceConfig());
    engine.scheduleResourceRequest(1, {
      id: 'external',
      aircraftId: 'OTHER',
      resourceIds: ['DEMO_INTERSECTION'],
      durationTicks: 20,
    });
    engine.scheduleTaxiClearance(2, 'SIM101', 1000);
    engine.stepTicks(20);
    expect(engine.getState().aircraft.SIM101!.waitReason).toBe(
      'TAXI_SEGMENT_BUSY',
    );
    expect(engine.getState().aircraft.SIM101!.pose.position.eastM).toBe(-80);
    engine.stepTicks(1);
    expect(engine.getState().aircraft.SIM101!.phase).toBe('TAXI_OUT');
  });

  it('keeps the whole aircraft clear before release and stops at both destinations', () => {
    const engine = movingEngine();
    let firstFinishedTick = 0;
    for (let tick = 1; tick <= 600; tick++) {
      engine.stepTicks(1);
      const state = engine.getState();
      const a = state.aircraft.SIM101!;
      const b = state.aircraft.SIM202!;
      const active = Object.values(state.reservations).filter(
        (reservation) => reservation.status === 'ACTIVE',
      );
      expect(active.length).toBeLessThanOrEqual(1);
      // Rectangular aircraft footprints on perpendicular paths never overlap.
      const xGap = Math.abs(a.pose.position.eastM - b.pose.position.eastM);
      const yGap = Math.abs(a.pose.position.northM - b.pose.position.northM);
      expect(xGap >= 22 || yGap >= 22).toBe(true);
      if (a.phase === 'TAXI_OUT') expect(active[0]?.aircraftId).toBe(a.id);
      if (b.phase === 'TAXI_OUT') expect(active[0]?.aircraftId).toBe(b.id);
      if (!firstFinishedTick && a.pose.position.eastM === 80)
        firstFinishedTick = tick;
      if (!firstFinishedTick) expect(b.pose.position.northM).toBe(-80);
    }
    const state = engine.getState();
    expect(state.aircraft.SIM101!.pose.position).toEqual({
      eastM: 80,
      northM: 0,
      upM: 0,
    });
    expect(state.aircraft.SIM202!.pose.position).toEqual({
      eastM: 0,
      northM: 80,
      upM: 0,
    });
    expect(
      state.events.filter((event) => event.type === 'TAXI_STARTED')[1]!.tick,
    ).toBe(firstFinishedTick + 1);
    for (const aircraft of Object.values(state.aircraft)) {
      expect(aircraft.phase).toBe('HOLD_SHORT');
      expect(aircraft.waitReason).toBe('RUNWAY_SLOT');
      expect(aircraft.groundSpeedMps).toBe(0);
      expect(aircraft.activeReservationIds).toEqual([]);
      expect(aircraft.activeClearanceIds).toEqual([]);
    }
    expect(
      Object.values(state.reservations).every(
        (reservation) => reservation.status === 'RELEASED',
      ),
    ).toBe(true);
    expect(
      Object.values(state.clearances).every(
        (clearance) => clearance.status === 'COMPLETED',
      ),
    ).toBe(true);
  });

  it.each([1, 2, 5, 10] as const)(
    'reproduces all motion, state, and logs at %sx with reversed inputs',
    (rate) => {
      const reference = movingEngine();
      reference.stepTicks(600);
      const engine = movingEngine(true);
      engine.setRate(rate);
      engine.resume();
      for (let index = 0; index < 600 / rate; index++)
        engine.advanceWallTime(100);
      expect(engine.getState()).toEqual(reference.getState());
    },
  );

  it('protects authoritative state and input geometry and stays paused unless explicitly stepped', () => {
    const config = createSyntheticSurfaceConfig();
    const engine = new SimulationEngine(config);
    config.surface!.nodes[0]!.position.eastM = 999;
    engine.scheduleTaxiClearance(1, 'SIM101', 1000);
    engine.advanceWallTime(10000);
    expect(engine.tick).toBe(0);
    engine.getState().aircraft.SIM101!.pose.position.eastM = 999;
    expect(engine.getState().aircraft.SIM101!.pose.position.eastM).toBe(-80);
    engine.stepTicks(1);
    expect(engine.paused).toBe(true);
    expect(
      engine.getState().aircraft.SIM101!.pose.position.eastM,
    ).toBeGreaterThan(-80);
  });

  it('rejects illegal phase transitions and movement without both guards', () => {
    const aircraft = new SimulationEngine(
      createSyntheticSurfaceConfig(),
    ).getState().aircraft.SIM101!;
    expect(() =>
      transitionSurfacePhase(aircraft, 'TAKEOFF_ROLL', 1, {
        clearance: true,
        reservations: true,
      }),
    ).toThrow();
    expect(() =>
      transitionSurfacePhase(aircraft, 'TAXI_OUT', 1, {
        clearance: true,
        reservations: false,
      }),
    ).toThrow();
    expect(() =>
      transitionSurfacePhase(aircraft, 'TAXI_OUT', 1, {
        clearance: false,
        reservations: true,
      }),
    ).toThrow();
    transitionSurfacePhase(aircraft, 'TAXI_OUT', 1, {
      clearance: true,
      reservations: true,
    });
    aircraft.groundSpeedMps = 1;
    expect(() =>
      transitionSurfacePhase(aircraft, 'HOLD_SHORT', 2, {
        clearance: true,
        reservations: true,
      }),
    ).toThrow();
  });

  it('rejects invalid clearances and prevents generic commands from releasing surface claims', () => {
    const engine = movingEngine();
    expect(() => engine.scheduleTaxiClearance(0, 'SIM101', 1000)).toThrow();
    expect(() => engine.scheduleTaxiClearance(1, 'missing', 1000)).toThrow();
    expect(() => engine.scheduleTaxiClearance(1, 'SIM101', 0)).toThrow();
    expect(() =>
      engine.scheduleResourceRelease(20, 'surface:move:SIM101'),
    ).toThrow();
    expect(() =>
      engine.scheduleResourceRequest(1, {
        id: 'surface:move:SIM101',
        aircraftId: 'OTHER',
        resourceIds: ['DEMO_INTERSECTION'],
        durationTicks: 1,
      }),
    ).toThrow();
  });
});

describe('movement resource retention', () => {
  it('cannot expire or be double-booked before explicit release, including future reservations', () => {
    const config = createSyntheticSurfaceConfig();
    const arbiter = new ResourceArbiter(config.conflictZones!);
    arbiter.reserveBatch([
      {
        id: 'movement',
        aircraftId: 'A',
        resourceIds: ['DEMO_INTERSECTION'],
        requestedTick: 0,
        priority: 0,
        startsTick: 0,
        endsTick: 1,
        retainUntilReleased: true,
      },
    ]);
    expect(arbiter.advanceTo(100)).toEqual([]);
    const future = {
      id: 'future',
      aircraftId: 'B',
      resourceIds: ['DEMO_INTERSECTION'],
      requestedTick: 100,
      priority: 0,
      startsTick: 200,
      endsTick: 201,
    };
    expect(arbiter.reserveBatch([future])[0]!.granted).toBe(false);
    arbiter.releaseRequest('movement');
    expect(arbiter.reserveBatch([future])[0]!.granted).toBe(true);
    expect(
      arbiter.reserveBatch([
        {
          ...future,
          id: 'now',
          startsTick: 100,
          endsTick: 101,
          retainUntilReleased: true,
        },
      ])[0]!.granted,
    ).toBe(false);
    expect(() =>
      arbiter.reserveBatch([
        { ...future, id: 'invalid', retainUntilReleased: true },
      ]),
    ).toThrow();
  });
});
