import { describe, expect, it } from 'vitest';
import { SimulationEngine } from '../packages/simulation/src/engine.js';
import { DepartureController } from '../packages/simulation/src/departure.js';
import { RunwayCoordinator } from '../packages/simulation/src/runway.js';
import { ResourceArbiter } from '../packages/simulation/src/resources.js';
import {
  createSyntheticDepartureConfig,
  scheduleBusyDepartureRunway,
} from '../packages/simulation/src/synthetic-departure.js';
import {
  distance,
  headingDifference,
} from '../packages/simulation/src/taxi-path.js';
import { DebugSimulationSession } from '../packages/simulation/src/debug-session.js';

describe('protected runway departure', () => {
  it('completes the lifecycle with continuous motion, separate permissions, and full-footprint releases', () => {
    const config = createSyntheticDepartureConfig(),
      engine = new SimulationEngine(config);
    engine.stepTicks(5953);
    let previous = engine.getState().aircraft.SIM101!;
    const phases = new Set<string>();
    const radius = Math.hypot(
      config.arrival!.type.lengthM / 2,
      config.arrival!.type.wingspanM / 2,
    );
    let linedUpStopped = false,
      airborneWithRunwayHeld = false;
    for (let tick = 5954; tick <= 7200; tick++) {
      engine.stepTicks(1);
      const world = engine.getState(),
        aircraft = world.aircraft.SIM101!;
      phases.add(aircraft.phase);
      expect(
        distance(aircraft.pose.position, previous.pose.position),
      ).toBeLessThanOrEqual(7.49);
      expect(
        Math.abs(
          headingDifference(
            aircraft.pose.headingTrueRad,
            previous.pose.headingTrueRad,
          ),
        ),
      ).toBeLessThanOrEqual(0.006668);
      expect(
        Math.abs(aircraft.groundSpeedMps - previous.groundSpeedMps),
      ).toBeLessThanOrEqual(0.200001);
      expect(
        Math.abs(aircraft.verticalSpeedMps - previous.verticalSpeedMps),
      ).toBeLessThanOrEqual(0.100001);
      expect(
        Math.abs(aircraft.pose.pitchRad - previous.pose.pitchRad),
      ).toBeLessThanOrEqual(0.002676);
      const held = aircraft.activeReservationIds.map(
        (id) => world.reservations[id]!.resourceId,
      );
      if (aircraft.phase === 'LINE_UP') {
        expect(aircraft.flightMode).toBe('SURFACE');
        expect(aircraft.pose.position.upM).toBe(0);
        expect(aircraft.groundSpeedMps).toBeLessThanOrEqual(4);
        expect(held).toContain('DEMO-RWY-PROTECTED');
        expect(
          Object.values(world.clearances).some(
            (item) => item.action === 'TAKEOFF',
          ),
        ).toBe(false);
        if (aircraft.waitReason === 'CLEARANCE_REQUIRED') {
          linedUpStopped = true;
          expect(aircraft.groundSpeedMps).toBe(0);
          expect(aircraft.activeClearanceIds).toEqual([]);
          expect(aircraft.pose.position.eastM).toBeCloseTo(0, 8);
          expect(held).toEqual(['DEMO-RWY-PROTECTED']);
        } else {
          expect(held).toContain('DEPARTURE_TAXILANE');
          expect(held).toContain('DEPARTURE_HOLD');
        }
      }
      if (aircraft.phase === 'TAKEOFF_ROLL') {
        expect(aircraft.flightMode).toBe('SURFACE');
        expect(aircraft.pose.position.upM).toBe(0);
        expect(aircraft.groundSpeedMps).toBeLessThan(
          config.arrival!.type.modeledLiftoffSpeedMps,
        );
      }
      if (aircraft.phase === 'INITIAL_CLIMB') {
        expect(aircraft.flightMode).toBe('AIR');
        expect(aircraft.pose.position.upM).toBeGreaterThan(
          previous.pose.position.upM,
        );
        expect(aircraft.groundSpeedMps).toBeCloseTo(
          config.arrival!.type.modeledLiftoffSpeedMps,
          8,
        );
        if (aircraft.pose.position.northM <= 1500 + radius) {
          airborneWithRunwayHeld = true;
          expect(held).toContain('DEMO-RWY-PROTECTED');
        } else expect(held).toEqual([]);
      }
      if (
        ['LINE_UP', 'TAKEOFF_ROLL', 'INITIAL_CLIMB'].includes(aircraft.phase) &&
        aircraft.groundSpeedMps > 0
      ) {
        const permission = world.clearances[aircraft.activeClearanceIds[0]!]!;
        expect(permission).toMatchObject({
          action: aircraft.phase === 'LINE_UP' ? 'LINE_UP' : 'TAKEOFF',
          issuedBy: 'RUNWAY',
          resourceId: 'DEMO-RWY',
          runwayDirectionId: 'DEMO-01',
          locationNodeId: 'LINEUP-END',
          status: 'ACTIVE',
        });
        expect(permission.expiresTick).toBeGreaterThan(world.tick);
      }
      previous = aircraft;
    }
    expect([...phases]).toEqual([
      'HOLD_SHORT',
      'LINE_UP',
      'TAKEOFF_ROLL',
      'INITIAL_CLIMB',
      'EXITED',
    ]);
    expect(linedUpStopped && airborneWithRunwayHeld).toBe(true);
    const state = engine.getState(),
      aircraft = state.aircraft.SIM101!;
    expect(aircraft.activeClearanceIds).toEqual([]);
    expect(aircraft.activeReservationIds).toEqual([]);
    expect(aircraft.pose.position.northM).toBeCloseTo(3500, 8);
    expect(aircraft.pose.position.upM).toBeGreaterThan(200);
    expect(
      Object.values(state.reservations).every(
        (item) => item.status === 'RELEASED',
      ),
    ).toBe(true);
    const at = (type: string) =>
      state.events.find((event) => event.type === type)!.tick;
    expect(at('TAKEOFF_CLEARED') - at('LINEUP_COMPLETE')).toBe(
      config.departure!.takeoffHandoffTicks,
    );
    expect(at('AIRCRAFT_LIFTOFF')).toBeLessThan(at('DEPARTURE_RUNWAY_VACATED'));
    expect(at('DEPARTURE_RUNWAY_VACATED')).toBeLessThan(at('DEPARTURE_EXITED'));
    expect(
      state.events.filter((event) => event.type === 'DEPARTURE_EXITED'),
    ).toHaveLength(1);
  });

  it.each(['DEMO-01', 'DEMO-19'])(
    'holds outside for an occupied %s and retries only after explicit release',
    (direction) => {
      const engine = new SimulationEngine(createSyntheticDepartureConfig());
      engine.scheduleRunwayReservation(5800, {
        id: 'occupied',
        aircraftId: 'OP',
        runwayDirectionId: direction,
        durationTicks: 1,
      });
      engine.scheduleResourceRelease(7000, 'occupied');
      engine.stepTicks(6999);
      const waiting = engine.getState(),
        aircraft = waiting.aircraft.SIM101!;
      expect(aircraft).toMatchObject({
        phase: 'HOLD_SHORT',
        groundSpeedMps: 0,
        waitReason: 'RUNWAY_SLOT',
      });
      expect(aircraft.pose.position.eastM).toBe(-80);
      expect(aircraft.activeReservationIds).toHaveLength(2);
      expect(
        Object.values(waiting.clearances).some((item) =>
          ['LINE_UP', 'TAKEOFF'].includes(item.action),
        ),
      ).toBe(false);
      expect(
        waiting.events.filter(
          (event) => event.type === 'DEPARTURE_RUNWAY_WAITING',
        ),
      ).toHaveLength(1);
      engine.stepTicks(1);
      expect(engine.getState().aircraft.SIM101!.phase).toBe('LINE_UP');
      expect(engine.getState().aircraft.SIM101!.groundSpeedMps).toBe(0);
      engine.stepTicks(2000);
      expect(engine.getState().aircraft.SIM101!.phase).toBe('EXITED');
    },
  );

  it('lineup authority cannot start a takeoff and estimated expiry cannot free an occupied runway', () => {
    const config = createSyntheticDepartureConfig();
    config.departure!.takeoffEnabled = false;
    const engine = new SimulationEngine(config);
    engine.scheduleRunwayReservation(6500, {
      id: 'competitor',
      aircraftId: 'OP',
      runwayDirectionId: 'DEMO-19',
      durationTicks: 1,
      maxWaitTicks: 4000,
    });
    engine.stepTicks(6500);
    const position = engine.getState().aircraft.SIM101!.pose;
    engine.stepTicks(3500);
    const world = engine.getState(),
      aircraft = world.aircraft.SIM101!;
    expect(aircraft).toMatchObject({
      phase: 'LINE_UP',
      groundSpeedMps: 0,
      airSpeedMps: 0,
      waitReason: 'CLEARANCE_REQUIRED',
    });
    expect(aircraft.pose).toEqual(position);
    expect(aircraft.activeClearanceIds).toEqual([]);
    expect(
      Object.values(world.clearances).some((item) => item.action === 'TAKEOFF'),
    ).toBe(false);
    const held = world.reservations[aircraft.activeReservationIds[0]!]!;
    expect(held.status).toBe('ACTIVE');
    expect(held.endsTick).toBeLessThan(world.tick);
    expect(
      Object.values(world.reservations).some(
        (item) => item.aircraftId === 'OP',
      ),
    ).toBe(false);
  });

  it('keeps both the ground lane and physical runway unavailable during entry, then releases each safely', () => {
    const engine = new SimulationEngine(createSyntheticDepartureConfig());
    engine.scheduleResourceRequest(6000, {
      id: 'lane-follower',
      aircraftId: 'FOLLOWER',
      resourceIds: ['DEPARTURE_TAXILANE'],
      durationTicks: 1,
      maxWaitTicks: 1000,
    });
    engine.scheduleRunwayReservation(6000, {
      id: 'runway-follower',
      aircraftId: 'RUNWAY-OP',
      runwayDirectionId: 'DEMO-19',
      durationTicks: 1,
      maxWaitTicks: 2000,
    });
    engine.stepTicks(7200);
    const world = engine.getState();
    const at = (type: string) =>
      world.events.find((event) => event.type === type)!.tick;
    const claim = (id: string) =>
      Object.values(world.reservations).find((item) => item.requestId === id)!;
    expect(claim('lane-follower').startsTick).toBe(
      at('DEPARTURE_GROUND_VACATED') + 1,
    );
    expect(claim('runway-follower').startsTick).toBe(
      at('DEPARTURE_RUNWAY_VACATED') + 1,
    );
  });

  it.each([1, 2, 5, 10] as const)(
    'replays blocked departure identically at %sx',
    (rate) => {
      const expected = new SimulationEngine(createSyntheticDepartureConfig());
      scheduleBusyDepartureRunway(expected);
      expected.stepTicks(9000);
      const actual = new SimulationEngine(createSyntheticDepartureConfig());
      scheduleBusyDepartureRunway(actual);
      actual.setRate(rate);
      actual.resume();
      for (let index = 0; index < 9000 / rate; index++)
        actual.advanceWallTime(100);
      expect(actual.getState()).toEqual(expected.getState());
    },
  );

  it('never activates departure after a denied arrival', () => {
    const engine = new SimulationEngine(createSyntheticDepartureConfig());
    engine.scheduleRunwayReservation(1, {
      id: 'blocked',
      aircraftId: 'OP',
      runwayDirectionId: 'DEMO-01',
      durationTicks: 9000,
      priority: -10,
    });
    engine.stepTicks(9000);
    expect(engine.getState().aircraft.SIM101!.phase).toBe('EXITED');
    expect(
      engine
        .getState()
        .events.some((event) => event.type.startsWith('DEPARTURE_')),
    ).toBe(false);
  });

  it('loads, completes and resets the new worker scenario without retaining authority', () => {
    const session = new DebugSimulationSession();
    session.handle({
      kind: 'LOAD_SCENARIO',
      scenarioId: 'SYNTHETIC-DEPARTURE-01',
    });
    const initial = session.snapshot();
    for (let index = 0; index < 900; index++)
      session.handle({ kind: 'STEP', ticks: 10 });
    expect(session.snapshot().completed).toBe(true);
    expect(session.snapshot().state.aircraft.SIM101!.phase).toBe('EXITED');
    session.handle({ kind: 'RESET' });
    expect(session.snapshot().state).toEqual(initial.state);
    expect(session.snapshot().paused).toBe(true);
  });

  it.each([
    'missing-handoff',
    'no-path',
    'disabled',
    'wingspan',
    'protection',
    'entry',
    'direction',
    'delay',
    'acceleration',
    'rotation',
    'climb',
    'exit',
    'runway-length',
    'ground-overlap',
  ])('rejects unsafe %s configuration', (failure) => {
    const config = createSyntheticDepartureConfig(),
      departure = config.departure!;
    const edge = config.surface!.edges.find(
      (item) => item.id === 'LINEUP-edge-0',
    )!;
    if (failure === 'missing-handoff') delete config.departureGround;
    if (failure === 'no-path') departure.lineupEdgeIds = [];
    if (failure === 'disabled') edge.enabled = false;
    if (failure === 'wingspan') edge.maxWingspanM = 10;
    if (failure === 'protection') edge.conflictZoneIds = ['DEPARTURE_TAXILANE'];
    if (failure === 'entry')
      config.runways!.directions[0]!.departureEntryNodeIds = [];
    if (failure === 'direction')
      config.departureGround!.runwayDirectionId = 'DEMO-19';
    if (failure === 'delay') departure.takeoffHandoffTicks = 0;
    if (failure === 'acceleration') departure.takeoffAccelerationMps2 = NaN;
    if (failure === 'rotation') departure.rotationSeconds = 500;
    if (failure === 'climb') departure.climbTransitionSeconds = -1;
    if (failure === 'exit') departure.exitDistanceBeyondRunwayM = 1;
    if (failure === 'runway-length') departure.takeoffAccelerationMps2 = 0.5;
    if (failure === 'ground-overlap')
      config.departureGround!.laneHalfWidthM = 60;
    expect(() => new SimulationEngine(config)).toThrow();
  });

  it('reserves departure request identities from generic scheduling', () => {
    const engine = new SimulationEngine(createSyntheticDepartureConfig());
    expect(() =>
      engine.scheduleRunwayReservation(1, {
        id: 'departure:spoof',
        aircraftId: 'SIM101',
        runwayDirectionId: 'DEMO-01',
        durationTicks: 1,
      }),
    ).toThrow('namespace');
  });
});

function guardHarness(phase: 'LINE_UP' | 'TAKEOFF_ROLL' | 'INITIAL_CLIMB') {
  const config = createSyntheticDepartureConfig(),
    prior = structuredClone(config);
  delete prior.departure;
  const engine = new SimulationEngine(prior);
  engine.stepTicks(5953);
  const world = engine.getState(),
    aircraft = world.aircraft.SIM101!;
  const arbiter = new ResourceArbiter(config.conflictZones!);
  arbiter.advanceTo(world.tick);
  const result = arbiter.reserveBatch([
    {
      id: 'departure-ground:move:SIM101',
      aircraftId: 'SIM101',
      resourceIds: ['DEPARTURE_TAXILANE', 'DEPARTURE_HOLD'],
      requestedTick: world.tick,
      startsTick: world.tick,
      endsTick: world.tick + 1,
      priority: 0,
      retainUntilReleased: true,
    },
  ])[0]!;
  if (!result.granted) throw new Error('Test cannot protect departure hold');
  aircraft.activeReservationIds = result.reservations.map((item) => item.id);
  const sync = () => {
    world.reservations = Object.fromEntries(
      arbiter.getReservations().map((item) => [item.id, item]),
    );
  };
  sync();
  const controller = new DepartureController(
    config.departure!,
    config.arrival!,
    config.departureGround!,
    config.surface!,
    config.conflictZones!,
    new RunwayCoordinator(
      config.runways!,
      config.conflictZones!,
      config.surface!.nodes,
      config.surface!.edges,
    ),
  );
  for (let tick = 5954; tick < 6800; tick++) {
    world.tick = tick;
    arbiter.advanceTo(tick);
    for (const decision of arbiter.reserveBatch(
      controller.prepare(world, () => {}),
    )) {
      sync();
      controller.accept(world, decision, () => {});
    }
    controller.move(world, arbiter, () => {});
    sync();
    if (aircraft.phase === phase && aircraft.groundSpeedMps > 0)
      return { world, controller, arbiter };
  }
  throw new Error('Test never reached departure movement');
}

describe.each(['LINE_UP', 'TAKEOFF_ROLL'] as const)(
  '%s authority guards',
  (phase) => {
    it.each([
      'action',
      'issuer',
      'direction',
      'node',
      'resource',
      'aircraft',
      'revoked',
      'expired',
      'future',
      'unlisted',
      'claim',
      'request',
      'timed',
      'phase',
      'mode',
    ])('rejects a corrupt %s before moving', (failure) => {
      const { world, controller, arbiter } = guardHarness(phase),
        aircraft = world.aircraft.SIM101!;
      const clearance = world.clearances[aircraft.activeClearanceIds[0]!]!;
      const reservation = Object.values(world.reservations).find(
        (item) => item.requestId === 'departure:runway:SIM101',
      )!;
      if (failure === 'action')
        clearance.action = phase === 'LINE_UP' ? 'TAKEOFF' : 'LINE_UP';
      if (failure === 'issuer') clearance.issuedBy = 'GROUND';
      if (failure === 'direction') clearance.runwayDirectionId = 'DEMO-19';
      if (failure === 'node') clearance.locationNodeId = 'OUT-HOLD';
      if (failure === 'resource') clearance.resourceId = 'DEPARTURE_HOLD';
      if (failure === 'aircraft') clearance.aircraftId = 'OTHER';
      if (failure === 'revoked') clearance.status = 'REVOKED';
      if (failure === 'expired') clearance.expiresTick = world.tick;
      if (failure === 'future') clearance.issuedTick = world.tick + 1;
      if (failure === 'unlisted') aircraft.activeClearanceIds = [];
      if (failure === 'claim') reservation.status = 'RELEASED';
      if (failure === 'request') reservation.requestId = 'unrelated-booking';
      if (failure === 'timed') delete reservation.releasePolicy;
      if (failure === 'phase') aircraft.phase = 'HOLD_SHORT';
      if (failure === 'mode') aircraft.flightMode = 'PUSHBACK';
      const pose = structuredClone(aircraft.pose);
      expect(() => controller.move(world, arbiter, () => {})).toThrow();
      expect(aircraft.pose).toEqual(pose);
    });
  },
);

it('requires retained runway protection after liftoff until the tail clears', () => {
  const { world, controller, arbiter } = guardHarness('INITIAL_CLIMB');
  world.aircraft.SIM101!.activeReservationIds = [];
  expect(() => controller.move(world, arbiter, () => {})).toThrow('protection');
});
