import { describe, expect, it } from 'vitest';
import { SimulationEngine } from '../packages/simulation/src/engine.js';
import { DepartureGroundController } from '../packages/simulation/src/departure-ground.js';
import { ResourceArbiter } from '../packages/simulation/src/resources.js';
import {
  createSyntheticDepartureGroundConfig,
  scheduleBusyDepartureLane,
} from '../packages/simulation/src/synthetic-departure-ground.js';
import {
  distance,
  headingDifference,
} from '../packages/simulation/src/taxi-path.js';

describe('departure from pushback to runway hold', () => {
  it('moves forward through stopped controller handoffs, clears the ramp and holds short without runway authority', () => {
    const config = createSyntheticDepartureGroundConfig(),
      engine = new SimulationEngine(config);
    engine.stepTicks(4108);
    let previous = engine.getState().aircraft.SIM101!;
    let rampMoved = false,
      groundMoved = false;
    for (let tick = 4109; tick <= 6500; tick++) {
      engine.stepTicks(1);
      const world = engine.getState(),
        aircraft = world.aircraft.SIM101!;
      expect(
        distance(aircraft.pose.position, previous.pose.position),
      ).toBeLessThanOrEqual(0.600001);
      expect(
        Math.abs(
          headingDifference(
            aircraft.pose.headingTrueRad,
            previous.pose.headingTrueRad,
          ),
        ),
      ).toBeLessThanOrEqual(0.010001);
      expect(aircraft.pose.position.eastM).toBeLessThanOrEqual(-80);
      expect(aircraft.pose.position.upM).toBe(0);
      if (aircraft.groundSpeedMps > 0) {
        const clearance = world.clearances[aircraft.activeClearanceIds[0]!]!;
        expect(clearance).toMatchObject({
          action: aircraft.phase === 'RAMP_OUT' ? 'RAMP_MOVE' : 'TAXI',
          issuedBy: aircraft.phase === 'RAMP_OUT' ? 'RAMP' : 'GROUND',
          status: 'ACTIVE',
          resourceId: aircraft.activeRouteId,
        });
        expect(clearance.expiresTick).toBeGreaterThan(tick);
        const east =
            aircraft.pose.position.eastM - previous.pose.position.eastM,
          north = aircraft.pose.position.northM - previous.pose.position.northM;
        expect(
          east * Math.sin(aircraft.pose.headingTrueRad) +
            north * Math.cos(aircraft.pose.headingTrueRad),
        ).toBeGreaterThanOrEqual(-1e-8);
        if (aircraft.phase === 'RAMP_OUT') rampMoved = true;
        if (aircraft.phase === 'TAXI_OUT') groundMoved = true;
      }
      if (
        world.events.some(
          (event) =>
            event.tick === tick && event.type === 'DEPARTURE_GROUND_HANDOFF',
        )
      ) {
        expect(aircraft.groundSpeedMps).toBe(0);
        expect(aircraft.activeClearanceIds).toEqual([]);
        expect(aircraft.activeReservationIds).toHaveLength(6);
      }
      previous = aircraft;
    }
    expect(rampMoved && groundMoved).toBe(true);
    const world = engine.getState(),
      aircraft = world.aircraft.SIM101!;
    expect(aircraft).toMatchObject({
      phase: 'HOLD_SHORT',
      flightMode: 'SURFACE',
      groundSpeedMps: 0,
      waitReason: 'RUNWAY_SLOT',
      assignedRunwayDirectionId: 'DEMO-01',
      pushbackStatus: 'COMPLETE',
      activeClearanceIds: [],
    });
    expect(aircraft.pose.position).toEqual(
      config.surface!.nodes.find((node) => node.id === 'OUT-HOLD')!.position,
    );
    expect(aircraft.pose.headingTrueRad).toBeCloseTo(Math.PI / 2, 8);
    expect(aircraft.activeRouteId).toBeUndefined();
    expect(
      Object.values(world.reservations)
        .filter((item) => item.status === 'ACTIVE')
        .map((item) => item.resourceId)
        .sort(),
    ).toEqual(['DEPARTURE_HOLD', 'DEPARTURE_TAXILANE']);
    expect(
      Object.values(world.clearances).filter((item) =>
        ['RUNWAY_CROSS', 'LINE_UP', 'TAKEOFF'].includes(item.action),
      ),
    ).toEqual([]);
    expect(
      world.events.some(
        (event) => event.tick > 4108 && event.type === 'RUNWAY_ENTRY',
      ),
    ).toBe(false);
    const tickOf = (type: string) =>
      world.events.find((event) => event.type === type)!.tick;
    expect(tickOf('RAMP_OUT_STARTED') - tickOf('DEPARTURE_RAMP_HANDOFF')).toBe(
      30,
    );
    expect(
      tickOf('TAXI_OUT_STARTED') - tickOf('DEPARTURE_GROUND_HANDOFF'),
    ).toBe(30);
    expect(tickOf('DEPARTURE_RAMP_VACATED')).toBeGreaterThan(
      tickOf('TAXI_OUT_STARTED'),
    );
    expect(tickOf('DEPARTURE_HOLD_SHORT')).toBeGreaterThan(
      tickOf('DEPARTURE_RAMP_VACATED'),
    );
  });

  it.each(['DEPARTURE_TAXILANE', 'DEPARTURE_HOLD'])(
    'keeps the pushback endpoint protected while %s blocks the outbound bundle',
    (resourceId) => {
      const engine = new SimulationEngine(
        createSyntheticDepartureGroundConfig(),
      );
      engine.scheduleResourceRequest(4000, {
        id: 'busy',
        aircraftId: 'OTHER',
        resourceIds: [resourceId],
        durationTicks: 100,
        retainUntilReleased: true,
      });
      engine.scheduleResourceRelease(6000, 'busy');
      engine.stepTicks(5999);
      const world = engine.getState(),
        aircraft = world.aircraft.SIM101!;
      expect(aircraft).toMatchObject({
        phase: 'RAMP_OUT',
        groundSpeedMps: 0,
        waitReason: 'TAXI_SEGMENT_BUSY',
        activeClearanceIds: [],
      });
      expect(aircraft.activeReservationIds).toHaveLength(3);
      expect(
        Object.values(world.reservations).some((item) =>
          item.requestId.startsWith('departure-ground:'),
        ),
      ).toBe(false);
      expect(
        world.events.filter(
          (event) => event.reasonCode === 'TAXI_SEGMENT_BUSY',
        ),
      ).toHaveLength(1);
      engine.stepTicks(3001);
      expect(engine.getState().aircraft.SIM101!.phase).toBe('HOLD_SHORT');
      expect(
        engine
          .getState()
          .events.find((event) => event.type === 'RAMP_OUT_STARTED')!.tick,
      ).toBe(6000);
    },
  );

  it('releases the inherited corridor only after full clearance and retains the final hold beyond estimates', () => {
    const engine = new SimulationEngine(createSyntheticDepartureGroundConfig());
    engine.scheduleResourceRequest(4109, {
      id: 'reuse-ramp',
      aircraftId: 'OTHER',
      resourceIds: ['PUSHBACK_CORRIDOR_A1'],
      durationTicks: 100,
      maxWaitTicks: 4000,
    });
    engine.scheduleResourceRequest(6100, {
      id: 'occupied-hold',
      aircraftId: 'OTHER',
      resourceIds: ['DEPARTURE_HOLD'],
      durationTicks: 100,
      maxWaitTicks: 100,
    });
    engine.stepTicks(10000);
    const world = engine.getState(),
      released = world.events.find(
        (event) => event.type === 'DEPARTURE_RAMP_VACATED',
      )!;
    expect(
      Object.values(world.reservations).find(
        (item) => item.requestId === 'reuse-ramp',
      )!.startsTick,
    ).toBe(released.tick + 1);
    expect(
      Object.values(world.reservations).some(
        (item) => item.requestId === 'occupied-hold',
      ),
    ).toBe(false);
    expect(
      world.aircraft.SIM101!.activeReservationIds.every(
        (id) => world.reservations[id]!.status === 'ACTIVE',
      ),
    ).toBe(true);
  });

  it('taxies to the hold while an unrelated runway booking remains occupied, then never enters', () => {
    const engine = new SimulationEngine(createSyntheticDepartureGroundConfig());
    engine.scheduleRunwayReservation(4200, {
      id: 'runway-busy',
      aircraftId: 'RUNWAY-OP',
      runwayDirectionId: 'DEMO-19',
      durationTicks: 100,
    });
    engine.stepTicks(9000);
    const world = engine.getState();
    expect(world.aircraft.SIM101!.phase).toBe('HOLD_SHORT');
    expect(
      Object.values(world.reservations).find(
        (item) => item.requestId === 'runway-busy',
      )!.status,
    ).toBe('ACTIVE');
    expect(
      world.events.some(
        (event) => event.tick > 4200 && event.type === 'RUNWAY_ENTRY',
      ),
    ).toBe(false);
  });

  it.each([1, 2, 5, 10] as const)(
    'replays the blocked lane identically at %sx',
    (rate) => {
      const expected = new SimulationEngine(
        createSyntheticDepartureGroundConfig(),
      );
      scheduleBusyDepartureLane(expected);
      expected.stepTicks(9000);
      const actual = new SimulationEngine(
        createSyntheticDepartureGroundConfig(),
      );
      scheduleBusyDepartureLane(actual);
      actual.setRate(rate);
      actual.resume();
      for (let tick = 0; tick < 9000 / rate; tick++)
        actual.advanceWallTime(100);
      expect(actual.getState()).toEqual(expected.getState());
    },
  );

  it('does not issue departure permissions after an arrival go-around', () => {
    const engine = new SimulationEngine(createSyntheticDepartureGroundConfig());
    engine.scheduleRunwayReservation(1, {
      id: 'busy',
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
        .events.some((event) => event.type === 'DEPARTURE_RAMP_HANDOFF'),
    ).toBe(false);
  });

  it.each([
    'pushback',
    'domain',
    'disabled',
    'scope',
    'runway',
    'boundary',
    'release-early',
    'release-late',
    'margin',
    'delay',
    'overlap',
    'resource-sharing',
  ])('rejects invalid %s configuration', (failure) => {
    const config = createSyntheticDepartureGroundConfig(),
      departure = config.departureGround!;
    const edge = config.surface!.edges.find(
      (item) => item.id === 'OUT-edge-0',
    )!;
    if (failure === 'pushback') delete config.turnaroundPushback;
    if (failure === 'domain') edge.controlDomain = 'GROUND';
    if (failure === 'disabled') edge.enabled = false;
    if (failure === 'scope')
      edge.conflictZoneIds = [
        config.runways!.physicalRunways[0]!.protectedZoneId,
      ];
    if (failure === 'runway') departure.runwayDirectionId = 'MISSING';
    if (failure === 'boundary') departure.rampBoundaryNodeId = 'OUT-HOLD';
    if (failure === 'release-early')
      departure.releaseAfterNodeId = 'OUT-BOUNDARY';
    if (failure === 'release-late') departure.releaseAfterNodeId = 'OUT-HOLD';
    if (failure === 'margin') departure.laneHalfWidthM = 500;
    if (failure === 'delay') departure.groundHandoffTicks = 0;
    if (failure === 'overlap')
      config.conflictZones!.find(
        (zone) => zone.id === 'DEPARTURE_RAMP_LANE',
      )!.incompatibleWith = [];
    if (failure === 'resource-sharing')
      edge.conflictZoneIds = ['ARRIVAL_RAMP_LANE'];
    expect(() => new SimulationEngine(config)).toThrow();
  });
});

function guardHarness(ground: boolean) {
  const config = createSyntheticDepartureGroundConfig(),
    prior = structuredClone(config);
  delete prior.departureGround;
  const engine = new SimulationEngine(prior);
  engine.stepTicks(4108);
  const world = engine.getState(),
    aircraft = world.aircraft.SIM101!,
    arbiter = new ResourceArbiter(config.conflictZones!);
  arbiter.advanceTo(world.tick);
  const claims = aircraft.activeReservationIds.map(
    (id) => world.reservations[id]!,
  );
  const result = arbiter.reserveBatch([
    {
      id: 'pushback:move:SIM101',
      aircraftId: 'SIM101',
      resourceIds: claims.map((item) => item.resourceId),
      requestedTick: world.tick,
      startsTick: world.tick,
      endsTick: world.tick + 1,
      priority: 0,
      retainUntilReleased: true,
    },
  ])[0]!;
  if (!result.granted) throw new Error('Test could not claim endpoint');
  aircraft.activeReservationIds = result.reservations.map((item) => item.id);
  const sync = () => {
    world.reservations = Object.fromEntries(
      arbiter.getReservations().map((item) => [item.id, item]),
    );
  };
  sync();
  const controller = new DepartureGroundController(
    config.departureGround!,
    config.arrival!,
    config.turnaroundPushback!,
    config.surface!,
    config.conflictZones!,
    config.runways!,
  );
  for (let tick = 4109; tick < 6500; tick++) {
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
    if (
      aircraft.groundSpeedMps > 0 &&
      aircraft.phase === (ground ? 'TAXI_OUT' : 'RAMP_OUT')
    )
      return { world, arbiter, controller };
  }
  throw new Error('Test never reached departure movement');
}

describe.each([false, true])(
  'departure movement guards (ground=%s)',
  (ground) => {
    it.each([
      'action',
      'issuer',
      'route',
      'node',
      'revoked',
      'expired',
      'claim',
      'parent',
      'phase',
      'tug',
      'runway',
    ])('rejects invalid %s before moving', (failure) => {
      const { world, arbiter, controller } = guardHarness(ground),
        aircraft = world.aircraft.SIM101!;
      const clearance = world.clearances[aircraft.activeClearanceIds[0]!]!;
      if (failure === 'action') clearance.action = 'TAKEOFF';
      if (failure === 'issuer') clearance.issuedBy = 'RUNWAY';
      if (failure === 'route') clearance.resourceId = 'other';
      if (failure === 'node') clearance.locationNodeId = 'other';
      if (failure === 'revoked') clearance.status = 'REVOKED';
      if (failure === 'expired') clearance.expiresTick = world.tick;
      if (failure === 'claim')
        Object.values(world.reservations).find(
          (item) => item.resourceId === 'DEPARTURE_TAXILANE',
        )!.status = 'RELEASED';
      if (failure === 'parent')
        Object.values(world.reservations).find(
          (item) => item.resourceId === 'PUSHBACK_CORRIDOR_A1',
        )!.status = 'RELEASED';
      if (failure === 'phase') aircraft.phase = 'LINE_UP';
      if (failure === 'tug') aircraft.pushbackStatus = 'ATTACHED';
      if (failure === 'runway') aircraft.assignedRunwayDirectionId = 'DEMO-19';
      const before = structuredClone(aircraft.pose);
      world.tick++;
      expect(() => controller.move(world, arbiter, () => {})).toThrow();
      expect(aircraft.pose).toEqual(before);
    });
  },
);
