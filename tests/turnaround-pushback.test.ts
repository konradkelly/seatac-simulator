import { describe, expect, it } from 'vitest';
import { SimulationEngine } from '../packages/simulation/src/engine.js';
import { DebugSimulationSession } from '../packages/simulation/src/debug-session.js';
import { ResourceArbiter } from '../packages/simulation/src/resources.js';
import { TurnaroundPushbackController } from '../packages/simulation/src/turnaround-pushback.js';
import { createTurnaroundTasks } from '../packages/simulation/src/turnaround.js';
import {
  distance,
  headingDifference,
} from '../packages/simulation/src/taxi-path.js';
import {
  createSyntheticTurnaroundConfig,
  scheduleBusyPushbackCorridor,
  SYNTHETIC_TURNAROUND_DURATION_TICKS,
} from '../packages/simulation/src/synthetic-turnaround.js';

describe('turnaround and protected pushback', () => {
  it('completes dependent tasks before reversing, with continuous pose and retained protection', () => {
    const config = createSyntheticTurnaroundConfig(),
      engine = new SimulationEngine(config);
    engine.stepTicks(2410);
    let previous = engine.getState().aircraft.SIM101!;
    expect(previous.phase).toBe('AT_STAND');
    const phases = [previous.phase];
    let reversedTicks = 0;
    for (let tick = 2411; tick <= 4400; tick++) {
      engine.stepTicks(1);
      const world = engine.getState(),
        aircraft = world.aircraft.SIM101!;
      if (phases.at(-1) !== aircraft.phase) phases.push(aircraft.phase);
      if (aircraft.flightMode === 'PARKED') {
        expect(aircraft.pose.position).toEqual(
          config.arrivalGround!.stand.parkingPosition,
        );
        expect(aircraft.groundSpeedMps).toBe(0);
      }
      expect(
        distance(previous.pose.position, aircraft.pose.position),
      ).toBeLessThanOrEqual(0.200001);
      expect(
        Math.abs(
          headingDifference(
            aircraft.pose.headingTrueRad,
            previous.pose.headingTrueRad,
          ),
        ),
      ).toBeLessThanOrEqual(0.2 / 60 + 1e-6);
      expect(
        Math.abs(aircraft.groundSpeedMps - previous.groundSpeedMps),
      ).toBeLessThanOrEqual(0.050001);
      if (aircraft.groundSpeedMps > 0) {
        reversedTicks++;
        const deltaEast =
          aircraft.pose.position.eastM - previous.pose.position.eastM;
        const deltaNorth =
          aircraft.pose.position.northM - previous.pose.position.northM;
        expect(
          deltaEast * Math.sin(aircraft.pose.headingTrueRad) +
            deltaNorth * Math.cos(aircraft.pose.headingTrueRad),
        ).toBeLessThan(0);
        expect(aircraft.phase).toBe('PUSHBACK');
        expect(aircraft.flightMode).toBe('PUSHBACK');
        expect(
          aircraft.turnaroundTasks!.every(
            (task) => task.status === 'COMPLETED',
          ),
        ).toBe(true);
        expect(aircraft.activeReservationIds).toHaveLength(4);
        expect(world.clearances[aircraft.activeClearanceIds[0]!]).toMatchObject(
          {
            action: 'PUSHBACK',
            issuedBy: 'RAMP',
            resourceId: aircraft.activeRouteId,
            status: 'ACTIVE',
          },
        );
      }
      if (aircraft.pushbackStatus !== 'COMPLETE')
        expect(
          Object.values(world.reservations).some(
            (item) =>
              item.resourceId === 'ARRIVAL_STAND_A1' &&
              item.status === 'ACTIVE',
          ),
        ).toBe(true);
      previous = aircraft;
    }
    const world = engine.getState(),
      aircraft = world.aircraft.SIM101!;
    expect(reversedTicks).toBeGreaterThan(500);
    expect(phases).toEqual([
      'AT_STAND',
      'TURNAROUND',
      'READY_FOR_PUSHBACK',
      'PUSHBACK',
      'RAMP_OUT',
    ]);
    expect(aircraft).toMatchObject({
      phase: 'RAMP_OUT',
      flightMode: 'SURFACE',
      groundSpeedMps: 0,
      pushbackStatus: 'COMPLETE',
      waitReason: 'CLEARANCE_REQUIRED',
      activeClearanceIds: [],
    });
    expect(aircraft.assignedStandId).toBeUndefined();
    expect(aircraft.activeRouteId).toBeUndefined();
    expect(aircraft.pose.position).toEqual(
      config.surface!.nodes.find((node) => node.id === 'PUSHBACK-END')!
        .position,
    );
    expect(aircraft.pose.headingTrueRad).toBeCloseTo(Math.PI / 2, 10);
    expect(
      Object.values(world.reservations)
        .filter((item) => item.status === 'ACTIVE')
        .map((item) => item.resourceId)
        .sort(),
    ).toEqual([
      'ARRIVAL_RAMP_LANE',
      'ARRIVAL_TAXILANE',
      'PUSHBACK_CORRIDOR_A1',
    ]);
    for (const task of aircraft.turnaroundTasks!) {
      expect(task.completedTick! - task.startedTick!).toBe(task.durationTicks);
      for (const id of task.dependsOn)
        expect(task.startedTick).toBeGreaterThanOrEqual(
          aircraft.turnaroundTasks!.find((item) => item.id === id)!
            .completedTick!,
        );
    }
    const tickOf = (type: string) =>
      world.events.find((event) => event.type === type)!.tick;
    expect(tickOf('TURNAROUND_STARTED')).toBe(2411);
    expect(tickOf('AIRCRAFT_READY')).toBe(3011);
    expect(tickOf('PUSHBACK_STARTED') - tickOf('PUSHBACK_CLEARED')).toBe(20);
    expect(tickOf('TUG_DISCONNECTED') - tickOf('PUSHBACK_STOPPED')).toBe(30);
    expect(tickOf('STAND_VACATED')).toBe(tickOf('PUSHBACK_COMPLETED'));
    expect(
      world.events.filter((event) => event.type === 'PUSHBACK_COMPLETED'),
    ).toHaveLength(1);
  });

  it.each(['PUSHBACK_CORRIDOR_A1', 'ARRIVAL_RAMP_LANE', 'ARRIVAL_TAXILANE'])(
    'holds at stand when %s is busy, without partial corridor claims',
    (resourceId) => {
      const config = createSyntheticTurnaroundConfig(),
        engine = new SimulationEngine(config);
      engine.scheduleResourceRequest(2500, {
        id: 'busy',
        aircraftId: 'RAMP-OP',
        resourceIds: [resourceId],
        durationTicks: 100,
        retainUntilReleased: true,
      });
      engine.scheduleResourceRelease(4500, 'busy');
      engine.stepTicks(4499);
      const waiting = engine.getState();
      expect(waiting.aircraft.SIM101).toMatchObject({
        phase: 'READY_FOR_PUSHBACK',
        waitReason: 'PUSHBACK_BLOCKED',
        groundSpeedMps: 0,
        flightMode: 'PARKED',
      });
      expect(waiting.aircraft.SIM101!.pose.position).toEqual(
        config.arrivalGround!.stand.parkingPosition,
      );
      expect(
        Object.values(waiting.reservations)
          .filter(
            (item) => item.aircraftId === 'SIM101' && item.status === 'ACTIVE',
          )
          .map((item) => item.resourceId),
      ).toEqual(['ARRIVAL_STAND_A1']);
      expect(
        Object.values(waiting.clearances).some(
          (item) => item.action === 'PUSHBACK',
        ),
      ).toBe(false);
      engine.stepTicks(1501);
      const world = engine.getState();
      expect(world.aircraft.SIM101!.pushbackStatus).toBe('COMPLETE');
      expect(
        world.events.find((event) => event.type === 'PUSHBACK_CLEARED')!.tick,
      ).toBe(4500);
      expect(
        world.events.filter((event) => event.reasonCode === 'PUSHBACK_BLOCKED'),
      ).toHaveLength(1);
    },
  );

  it('allows stand reuse only after vacating, and retains occupied lanes beyond estimates', () => {
    const engine = new SimulationEngine(createSyntheticTurnaroundConfig());
    engine.scheduleResourceRequest(3000, {
      id: 'next-stand',
      aircraftId: 'NEXT',
      resourceIds: ['ARRIVAL_STAND_A1'],
      durationTicks: 100,
      maxWaitTicks: 3000,
    });
    engine.scheduleResourceRequest(4200, {
      id: 'next-corridor',
      aircraftId: 'NEXT',
      resourceIds: ['PUSHBACK_CORRIDOR_A1'],
      durationTicks: 100,
      maxWaitTicks: 100,
    });
    engine.stepTicks(10000);
    const world = engine.getState(),
      vacated = world.events.find((event) => event.type === 'STAND_VACATED')!;
    const next = Object.values(world.reservations).find(
      (item) => item.requestId === 'next-stand',
    )!;
    expect(next.startsTick).toBe(vacated.tick + 1);
    expect(
      Object.values(world.reservations).some(
        (item) => item.requestId === 'next-corridor',
      ),
    ).toBe(false);
    expect(
      world.events.some(
        (event) =>
          event.type === 'RESOURCE_REQUEST_TIMED_OUT' &&
          event.details?.requestId === 'next-corridor',
      ),
    ).toBe(true);
    expect(
      world.aircraft.SIM101!.activeReservationIds.every(
        (id) => world.reservations[id]!.status === 'ACTIVE',
      ),
    ).toBe(true);
  });

  it('delayed prerequisites delay readiness and pushback without moving the aircraft', () => {
    const config = createSyntheticTurnaroundConfig();
    config.turnaroundPushback!.tasks = config.turnaroundPushback!.tasks.map(
      (task) => (task.id === 'fuel' ? { ...task, durationTicks: 1500 } : task),
    );
    const engine = new SimulationEngine(config);
    engine.stepTicks(3910);
    const aircraft = engine.getState().aircraft.SIM101!;
    expect(aircraft.phase).toBe('TURNAROUND');
    expect(
      aircraft.turnaroundTasks!.find((task) => task.id === 'board-passengers')!
        .status,
    ).toBe('PENDING');
    expect(aircraft.pose.position).toEqual(
      config.arrivalGround!.stand.parkingPosition,
    );
    engine.stepTicks(2090);
    expect(engine.getState().aircraft.SIM101!.pushbackStatus).toBe('COMPLETE');
  });

  it.each([1, 2, 5, 10] as const)(
    'replays identical events and state at %sx, independent of task input order',
    (rate) => {
      const expected = new SimulationEngine(createSyntheticTurnaroundConfig());
      scheduleBusyPushbackCorridor(expected);
      expected.stepTicks(6000);
      const config = createSyntheticTurnaroundConfig();
      config.turnaroundPushback!.tasks = [
        ...config.turnaroundPushback!.tasks,
      ].reverse();
      const actual = new SimulationEngine(config);
      scheduleBusyPushbackCorridor(actual);
      actual.setRate(rate);
      actual.resume();
      for (let tick = 0; tick < 6000 / rate; tick++)
        actual.advanceWallTime(100);
      expect(actual.getState()).toEqual(expected.getState());
    },
  );

  it('does not start services after a go-around', () => {
    const engine = new SimulationEngine(createSyntheticTurnaroundConfig());
    engine.scheduleRunwayReservation(1, {
      id: 'busy-runway',
      aircraftId: 'OP',
      runwayDirectionId: 'DEMO-01',
      durationTicks: 6000,
      priority: -10,
    });
    engine.stepTicks(6000);
    expect(engine.getState().aircraft.SIM101).toMatchObject({
      phase: 'EXITED',
    });
    expect(engine.getState().aircraft.SIM101!.turnaroundTasks).toBeUndefined();
  });

  it('resets service state, claims, and playback through the worker session', () => {
    const session = new DebugSimulationSession();
    expect(
      session.handle({
        kind: 'LOAD_SCENARIO',
        scenarioId: 'SYNTHETIC-TURNAROUND-01',
      }).kind,
    ).toBe('SNAPSHOT');
    session.handle({ kind: 'SET_RATE', rate: 10 });
    session.handle({ kind: 'RESUME' });
    for (
      let index = 0;
      index < SYNTHETIC_TURNAROUND_DURATION_TICKS / 10;
      index++
    )
      session.pump(100);
    expect(session.snapshot().state.aircraft.SIM101!.pushbackStatus).toBe(
      'COMPLETE',
    );
    expect(session.snapshot()).toMatchObject({ completed: true, paused: true });
    session.handle({ kind: 'RESET' });
    const reset = session.snapshot();
    expect(reset).toMatchObject({ paused: true, rate: 1 });
    expect(reset.state).toMatchObject({
      tick: 0,
      scenarioId: 'SYNTHETIC-TURNAROUND-01',
      reservations: {},
      events: [],
    });
    expect(reset.state.aircraft.SIM101!.turnaroundTasks).toBeUndefined();
    expect(reset.state.aircraft.SIM101!.pushbackStatus).toBeUndefined();
  });
});

describe('turnaround configuration validation', () => {
  it.each([
    'empty',
    'duplicate',
    'unknown',
    'cycle',
    'self',
    'zero',
    'fractional',
    'duplicate-dependency',
  ])('rejects %s service plans', (failure) => {
    const tasks = structuredClone([
      ...createSyntheticTurnaroundConfig().turnaroundPushback!.tasks,
    ]);
    if (failure === 'empty') tasks.length = 0;
    if (failure === 'duplicate') tasks.push(tasks[0]!);
    if (failure === 'unknown') tasks[0]!.dependsOn = ['unknown'];
    if (failure === 'cycle') tasks[0]!.dependsOn = ['board-passengers'];
    if (failure === 'self') tasks[0]!.dependsOn = [tasks[0]!.id];
    if (failure === 'zero') tasks[0]!.durationTicks = 0;
    if (failure === 'fractional') tasks[0]!.durationTicks = 0.5;
    if (failure === 'duplicate-dependency')
      tasks[1]!.dependsOn = ['unload-passengers', 'unload-passengers'];
    expect(() => createTurnaroundTasks(tasks)).toThrow();
  });

  it.each([
    'missing-stand',
    'disabled',
    'domain',
    'span',
    'heading',
    'end-node',
    'template',
    'radius',
    'corridor',
    'stand-conflict',
    'speed',
    'delay',
    'unknown-edge',
  ])('rejects invalid pushback %s', (failure) => {
    const config = createSyntheticTurnaroundConfig(),
      pushback = config.turnaroundPushback!;
    const edge = config.surface!.edges.find(
      (item) => item.id === 'PUSHBACK-edge-0',
    )!;
    if (failure === 'missing-stand') delete config.arrivalGround;
    if (failure === 'disabled') edge.enabled = false;
    if (failure === 'domain') edge.controlDomain = 'GROUND';
    if (failure === 'span') edge.maxWingspanM = 10;
    if (failure === 'heading') pushback.endHeadingTrueRad = 0;
    if (failure === 'end-node')
      config.surface!.nodes.find((node) => node.id === 'PUSHBACK-END')!.kind =
        'WAYPOINT';
    if (failure === 'template')
      config.arrivalGround!.stand.pushbackPathNodeIds = [];
    if (failure === 'radius') pushback.standClearanceRadiusM = 1000;
    if (failure === 'corridor') edge.conflictZoneIds = ['ARRIVAL_RAMP_LANE'];
    if (failure === 'stand-conflict')
      config.conflictZones!.find(
        (zone) => zone.id === 'PUSHBACK_CORRIDOR_A1',
      )!.incompatibleWith = ['ARRIVAL_STAND_A1'];
    if (failure === 'speed') pushback.speedMps = NaN;
    if (failure === 'delay') pushback.tugDisconnectTicks = 0;
    if (failure === 'unknown-edge') pushback.pushbackEdgeIds = ['unknown'];
    expect(() => new SimulationEngine(config)).toThrow();
  });

  it('rejects runway overlap even when the route has corridor claims', () => {
    const config = createSyntheticTurnaroundConfig(),
      strips = structuredClone(config.runways!.physicalRunways);
    strips[0]!.endpointA.eastM = strips[0]!.endpointB.eastM = -450;
    expect(
      () =>
        new TurnaroundPushbackController(
          config.turnaroundPushback!,
          config.arrival!,
          config.arrivalGround!,
          config.surface!,
          config.conflictZones!,
          strips,
        ),
    ).toThrow('fully outside runway protection');
  });
});

function guardedPushback() {
  const config = createSyntheticTurnaroundConfig(),
    arrivalOnly = structuredClone(config);
  delete arrivalOnly.turnaroundPushback;
  const engine = new SimulationEngine(arrivalOnly);
  engine.stepTicks(2410);
  const world = engine.getState(),
    arbiter = new ResourceArbiter(config.conflictZones!);
  arbiter.advanceTo(world.tick);
  const [decision] = arbiter.reserveBatch([
    {
      id: 'parked',
      aircraftId: 'SIM101',
      resourceIds: ['ARRIVAL_STAND_A1'],
      requestedTick: world.tick,
      startsTick: world.tick,
      endsTick: world.tick + 1,
      priority: 0,
      retainUntilReleased: true,
    },
  ]);
  if (!decision?.granted) throw new Error('Could not reserve test stand');
  world.aircraft.SIM101!.activeReservationIds = decision.reservations.map(
    (item) => item.id,
  );
  const sync = () => {
    world.reservations = Object.fromEntries(
      arbiter.getReservations().map((item) => [item.id, item]),
    );
  };
  sync();
  const controller = new TurnaroundPushbackController(
    config.turnaroundPushback!,
    config.arrival!,
    config.arrivalGround!,
    config.surface!,
    config.conflictZones!,
    config.runways!.physicalRunways,
  );
  for (let tick = 2411; tick <= 3062; tick++) {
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
  }
  return { controller, world, arbiter };
}

describe('pushback authority guards', () => {
  it.each([
    'action',
    'issuer',
    'scope',
    'node',
    'revoked',
    'expired',
    'future',
    'aircraft',
    'stand',
    'corridor',
    'claim-owner',
    'claim-retention',
    'clearance-list',
    'phase',
    'flight-mode',
  ])('rejects invalid %s before moving', (failure) => {
    const { controller, world, arbiter } = guardedPushback(),
      aircraft = world.aircraft.SIM101!;
    const clearance = world.clearances[aircraft.activeClearanceIds[0]!]!;
    const corridor = Object.values(world.reservations).find(
      (item) => item.resourceId === 'PUSHBACK_CORRIDOR_A1',
    )!;
    if (failure === 'action') clearance.action = 'TAXI';
    if (failure === 'issuer') clearance.issuedBy = 'GROUND';
    if (failure === 'scope') clearance.resourceId = 'other';
    if (failure === 'node') clearance.locationNodeId = 'other';
    if (failure === 'revoked') clearance.status = 'REVOKED';
    if (failure === 'expired') clearance.expiresTick = world.tick;
    if (failure === 'future') clearance.issuedTick = world.tick + 2;
    if (failure === 'aircraft') clearance.aircraftId = 'OTHER';
    if (failure === 'stand')
      world.reservations[aircraft.activeReservationIds[0]!]!.status =
        'RELEASED';
    if (failure === 'corridor') corridor.status = 'RELEASED';
    if (failure === 'claim-owner') corridor.aircraftId = 'OTHER';
    if (failure === 'claim-retention') delete corridor.releasePolicy;
    if (failure === 'clearance-list') aircraft.activeClearanceIds = [];
    if (failure === 'phase') aircraft.phase = 'TAXI_OUT';
    if (failure === 'flight-mode') aircraft.flightMode = 'SURFACE';
    const before = structuredClone(aircraft.pose);
    world.tick++;
    expect(() => controller.move(world, arbiter, () => {})).toThrow();
    expect(aircraft.pose).toEqual(before);
  });
});
