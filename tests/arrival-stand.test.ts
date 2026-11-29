import { describe, expect, it } from 'vitest';
import { SimulationEngine } from '../packages/simulation/src/engine.js';
import { ArrivalGroundController } from '../packages/simulation/src/arrival-ground.js';
import {
  createSyntheticArrivalToStandConfig,
  SYNTHETIC_STAND_DURATION_TICKS,
} from '../packages/simulation/src/synthetic-arrival-stand.js';
import { ResourceArbiter } from '../packages/simulation/src/resources.js';
import { DebugSimulationSession } from '../packages/simulation/src/debug-session.js';

describe('synthetic arrival to stand', () => {
  it('hands off at full stops, requires scoped authority, parks aligned, and retains only stand occupancy', () => {
    const config = createSyntheticArrivalToStandConfig(),
      engine = new SimulationEngine(config);
    let previous = engine.getState().aircraft.SIM101!;
    for (let tick = 1; tick <= SYNTHETIC_STAND_DURATION_TICKS; tick++) {
      engine.stepTicks(1);
      const world = engine.getState(),
        aircraft = world.aircraft.SIM101!;
      if (['TAXI_IN', 'RAMP_IN', 'AT_STAND'].includes(previous.phase)) {
        expect(
          Math.hypot(
            aircraft.pose.position.eastM - previous.pose.position.eastM,
            aircraft.pose.position.northM - previous.pose.position.northM,
          ),
        ).toBeLessThanOrEqual(0.500001);
        expect(aircraft.pose.position.eastM).toBeLessThan(-100);
        expect(aircraft.pose.position.upM).toBe(0);
      }
      if (
        aircraft.groundSpeedMps > 0 &&
        (aircraft.phase === 'TAXI_IN' || aircraft.phase === 'RAMP_IN')
      ) {
        const clearance = world.clearances[aircraft.activeClearanceIds[0]!]!;
        expect(clearance).toMatchObject({
          issuedBy: aircraft.phase === 'TAXI_IN' ? 'GROUND' : 'RAMP',
          action: aircraft.phase === 'TAXI_IN' ? 'TAXI' : 'RAMP_MOVE',
          status: 'ACTIVE',
          resourceId: aircraft.activeRouteId,
        });
        expect(clearance.expiresTick).toBeGreaterThan(tick);
        expect(aircraft.activeReservationIds).toHaveLength(3);
        expect(aircraft.groundSpeedMps).toBeLessThanOrEqual(
          aircraft.phase === 'TAXI_IN' ? 5 : 2,
        );
      }
      if (
        world.events.some(
          (event) =>
            event.tick === tick &&
            (event.type === 'GROUND_HANDOFF_COMPLETED' ||
              event.type === 'RAMP_HANDOFF_COMPLETED'),
        )
      ) {
        expect(aircraft.groundSpeedMps).toBe(0);
        expect(aircraft.activeClearanceIds).toEqual([]);
      }
      previous = aircraft;
    }
    const world = engine.getState(),
      aircraft = world.aircraft.SIM101!;
    expect(aircraft).toMatchObject({
      phase: 'AT_STAND',
      flightMode: 'PARKED',
      assignedStandId: 'DEMO-A1',
      groundSpeedMps: 0,
      waitReason: 'NONE',
      activeClearanceIds: [],
    });
    expect(aircraft.pose.position).toEqual(
      config.arrivalGround!.stand.parkingPosition,
    );
    expect(aircraft.pose.headingTrueRad).toBeCloseTo(
      config.arrivalGround!.stand.headingTrueRad,
      8,
    );
    expect(aircraft.activeRouteId).toBeUndefined();
    expect(
      Object.values(world.reservations)
        .filter((item) => item.status === 'ACTIVE')
        .map((item) => item.resourceId),
    ).toEqual(['ARRIVAL_STAND_A1']);
    expect(
      Object.values(world.clearances).map((item) => [
        item.issuedBy,
        item.action,
        item.status,
      ]),
    ).toEqual([
      ['RUNWAY', 'LAND', 'COMPLETED'],
      ['GROUND', 'TAXI', 'COMPLETED'],
      ['RAMP', 'RAMP_MOVE', 'COMPLETED'],
    ]);
    const milestones = [
      'GROUND_HANDOFF_COMPLETED',
      'TAXI_IN_STARTED',
      'RAMP_HANDOFF_COMPLETED',
      'RAMP_IN_STARTED',
      'AIRCRAFT_PARKED',
    ];
    expect(
      world.events
        .filter((event) => milestones.includes(event.type))
        .map((event) => [event.type, event.tick]),
    ).toEqual([
      ['GROUND_HANDOFF_COMPLETED', 1319],
      ['TAXI_IN_STARTED', 1349],
      ['RAMP_HANDOFF_COMPLETED', 1862],
      ['RAMP_IN_STARTED', 1892],
      ['AIRCRAFT_PARKED', 2410],
    ]);
  });

  it.each(['ARRIVAL_STAND_A1', 'ARRIVAL_TAXILANE', 'ARRIVAL_RAMP_LANE'])(
    'waits without partial claims when %s is busy and retries after release',
    (resourceId) => {
      const config = createSyntheticArrivalToStandConfig(),
        engine = new SimulationEngine(config);
      engine.scheduleResourceRequest(1, {
        id: 'busy',
        aircraftId: 'OP',
        resourceIds: [resourceId],
        durationTicks: 3600,
        retainUntilReleased: true,
      });
      engine.scheduleResourceRelease(1800, 'busy');
      engine.scheduleRunwayReservation(1400, {
        id: 'next-runway-op',
        aircraftId: 'NEXT',
        runwayDirectionId: 'DEMO-01',
        durationTicks: 100,
      });
      engine.stepTicks(1799);
      const waiting = engine.getState(),
        aircraft = waiting.aircraft.SIM101!;
      expect(aircraft).toMatchObject({
        phase: 'TAXI_IN',
        groundSpeedMps: 0,
        activeClearanceIds: [],
        activeReservationIds: [],
        waitReason:
          resourceId === 'ARRIVAL_STAND_A1'
            ? 'STAND_UNAVAILABLE'
            : 'TAXI_SEGMENT_BUSY',
      });
      expect(aircraft.assignedStandId).toBeUndefined();
      expect(
        waiting.events.filter((event) => event.type === 'AIRCRAFT_HOLDING'),
      ).toHaveLength(1);
      expect(
        Object.values(waiting.reservations).some(
          (item) => item.aircraftId === 'NEXT' && item.status === 'ACTIVE',
        ),
      ).toBe(true);
      engine.stepTicks(1);
      expect(
        engine.getState().aircraft.SIM101!.activeReservationIds,
      ).toHaveLength(3);
      engine.stepTicks(1800);
      expect(engine.getState().aircraft.SIM101!.phase).toBe('AT_STAND');
    },
  );

  it('keeps the parked stand unavailable while returning movement lanes to other operations', () => {
    const config = createSyntheticArrivalToStandConfig(),
      engine = new SimulationEngine(config);
    engine.scheduleResourceRequest(2500, {
      id: 'stand-contender',
      aircraftId: 'OTHER',
      resourceIds: ['ARRIVAL_STAND_A1'],
      durationTicks: 100,
      maxWaitTicks: 0,
    });
    engine.scheduleResourceRequest(2500, {
      id: 'lane-contender',
      aircraftId: 'OTHER',
      resourceIds: ['ARRIVAL_TAXILANE', 'ARRIVAL_RAMP_LANE'],
      durationTicks: 100,
    });
    engine.stepTicks(2501);
    const world = engine.getState();
    expect(
      world.events.some(
        (event) =>
          event.type === 'RESOURCE_REQUEST_TIMED_OUT' &&
          event.details?.requestId === 'stand-contender',
      ),
    ).toBe(true);
    expect(
      Object.values(world.reservations).filter(
        (item) => item.aircraftId === 'OTHER' && item.status === 'ACTIVE',
      ),
    ).toHaveLength(2);
    expect(world.aircraft.SIM101!.phase).toBe('AT_STAND');
  });

  it.each([1, 2, 5, 10] as const)(
    'replays the complete arrival and parking exactly at %sx',
    (rate) => {
      const config = createSyntheticArrivalToStandConfig(),
        expected = new SimulationEngine(config),
        actual = new SimulationEngine(config);
      expected.stepTicks(SYNTHETIC_STAND_DURATION_TICKS);
      actual.setRate(rate);
      actual.resume();
      for (
        let index = 0;
        index < SYNTHETIC_STAND_DURATION_TICKS / rate;
        index++
      )
        actual.advanceWallTime(100);
      expect(actual.getState()).toEqual(expected.getState());
    },
  );

  it('never assigns a stand or issues surface permission after the blocked-runway go-around', () => {
    const config = createSyntheticArrivalToStandConfig(),
      engine = new SimulationEngine(config);
    engine.scheduleRunwayReservation(1, {
      id: 'blocked',
      aircraftId: 'OP',
      runwayDirectionId: 'DEMO-01',
      durationTicks: 3600,
      priority: -10,
    });
    engine.stepTicks(SYNTHETIC_STAND_DURATION_TICKS);
    const world = engine.getState();
    expect(world.aircraft.SIM101!.phase).toBe('EXITED');
    expect(world.aircraft.SIM101!.assignedStandId).toBeUndefined();
    expect(world.clearances).toEqual({});
    expect(
      world.events.some((event) => event.type === 'GROUND_HANDOFF_COMPLETED'),
    ).toBe(false);
  });

  it.each([
    'span',
    'heading',
    'position',
    'handoff',
    'disabled',
    'domain',
    'stand-zone',
    'node',
  ] as const)('rejects invalid stand routing: %s', (failure) => {
    const config = createSyntheticArrivalToStandConfig();
    if (failure === 'span') config.arrivalGround!.stand.maxWingspanM = 10;
    if (failure === 'heading')
      config.arrivalGround!.stand.headingTrueRad = Math.PI / 2;
    if (failure === 'position')
      config.arrivalGround!.stand.parkingPosition.upM = NaN;
    if (failure === 'handoff') config.arrivalGround!.groundHandoffTicks = 0;
    if (failure === 'disabled')
      config.surface!.edges.find(
        (edge) => edge.id === 'ARRIVAL-taxi-in',
      )!.enabled = false;
    if (failure === 'domain')
      config.surface!.edges.find(
        (edge) => edge.id === 'ARRIVAL-stand-lead-in',
      )!.controlDomain = 'GROUND';
    if (failure === 'stand-zone')
      config.arrivalGround!.stand.clearanceZoneId = 'ARRIVAL_TAXILANE';
    if (failure === 'node')
      config.arrivalGround!.rampBoundaryNodeId = 'ARRIVAL-STAND-NODE';
    expect(() => new SimulationEngine(config)).toThrow();
  });

  it('rejects a ground/ramp route whose footprint overlaps another protected runway', () => {
    const config = createSyntheticArrivalToStandConfig();
    const strips = structuredClone(config.runways!.physicalRunways);
    strips[0]!.endpointA.eastM = -360;
    strips[0]!.endpointB.eastM = -360;
    expect(
      () =>
        new ArrivalGroundController(
          config.arrivalGround!,
          config.arrival!,
          config.surface!,
          config.conflictZones!,
          strips,
        ),
    ).toThrow('fully outside runway protection');
  });

  it('loads, completes and resets the stand case through the worker-facing session', () => {
    const sim = new DebugSimulationSession();
    expect(
      sim.handle({
        kind: 'LOAD_SCENARIO',
        scenarioId: 'SYNTHETIC-ARRIVAL-STAND-01',
      }).kind,
    ).toBe('SNAPSHOT');
    sim.handle({ kind: 'SET_RATE', rate: 10 });
    sim.handle({ kind: 'RESUME' });
    for (let index = 0; index < 360; index++) sim.pump(100);
    expect(sim.snapshot().state.aircraft.SIM101!.phase).toBe('AT_STAND');
    sim.handle({ kind: 'RESET' });
    const reset = sim.snapshot();
    expect(reset.state.aircraft.SIM101!.phase).toBe('APPROACH');
    expect(reset.state.aircraft.SIM101!.assignedStandId).toBeUndefined();
    expect(reset.state.reservations).toEqual({});
  });
});

function guardedHandoff(ramp: boolean) {
  const config = createSyntheticArrivalToStandConfig();
  const beforeGround = structuredClone(config);
  delete beforeGround.arrivalGround;
  const engine = new SimulationEngine(beforeGround);
  engine.stepTicks(1318);
  const world = engine.getState(),
    arbiter = new ResourceArbiter(config.conflictZones!);
  const controller = new ArrivalGroundController(
    config.arrivalGround!,
    config.arrival!,
    config.surface!,
    config.conflictZones!,
    config.runways!.physicalRunways,
  );
  for (let tick = 1319; tick <= (ramp ? 1892 : 1349); tick++) {
    world.tick = tick;
    arbiter.advanceTo(tick);
    for (const decision of arbiter.reserveBatch(
      controller.prepare(world, () => {}),
    )) {
      world.reservations = Object.fromEntries(
        arbiter.getReservations().map((item) => [item.id, item]),
      );
      controller.accept(world, decision, () => {});
    }
    controller.move(world, arbiter, () => {});
  }
  return { controller, world, arbiter };
}

describe.each([false, true])(
  'arrival ground movement guard (ramp=%s)',
  (ramp) => {
    it.each([
      'action',
      'issuer',
      'scope',
      'revoked',
      'expired',
      'stand',
      'claim',
      'clearance-list',
    ])('rejects movement with invalid %s', (failure) => {
      const { controller, world, arbiter } = guardedHandoff(ramp);
      const aircraft = world.aircraft.SIM101!,
        clearance = world.clearances[aircraft.activeClearanceIds[0]!]!;
      if (failure === 'action') clearance.action = 'LAND';
      if (failure === 'issuer') clearance.issuedBy = 'RUNWAY';
      if (failure === 'scope') clearance.resourceId = 'OTHER-ROUTE';
      if (failure === 'revoked') clearance.status = 'REVOKED';
      if (failure === 'expired') clearance.expiresTick = world.tick;
      if (failure === 'stand') aircraft.assignedStandId = 'OTHER-STAND';
      if (failure === 'claim')
        world.reservations[aircraft.activeReservationIds[0]!]!.status =
          'RELEASED';
      if (failure === 'clearance-list') aircraft.activeClearanceIds = [];
      const before = structuredClone(aircraft.pose);
      expect(() => controller.move(world, arbiter, () => {})).toThrow();
      expect(aircraft.pose).toEqual(before);
    });
  },
);
