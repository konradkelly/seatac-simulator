import { describe, expect, it } from 'vitest';
import { SimulationEngine } from '../packages/simulation/src/engine.js';
import {
  createSyntheticArrivalConfig,
  SYNTHETIC_ARRIVAL_DURATION_TICKS,
} from '../packages/simulation/src/synthetic-arrival.js';
import { DebugSimulationSession } from '../packages/simulation/src/debug-session.js';
import { RunwayCoordinator } from '../packages/simulation/src/runway.js';
import { mpsToKnots } from '../packages/shared/src/units.js';

function arrival(blocked = false) {
  const engine = new SimulationEngine(createSyntheticArrivalConfig());
  if (blocked)
    engine.scheduleRunwayReservation(1, {
      id: 'occupied',
      aircraftId: 'OP',
      runwayDirectionId: 'DEMO-01',
      durationTicks: SYNTHETIC_ARRIVAL_DURATION_TICKS,
      priority: -10,
    });
  return engine;
}
describe('synthetic arrival slice', () => {
  it('uses the airframe approach speed and a steady three-degree descent before a smooth flare', () => {
    const engine = arrival();
    const initial = engine.getState().aircraft.SIM101!;
    expect(mpsToKnots(initial.groundSpeedMps)).toBeCloseTo(140, 8);
    expect(initial.airSpeedMps).toBe(initial.groundSpeedMps);
    let previous = initial;
    let flareSamples = 0;
    for (let tick = 1; tick <= 466; tick++) {
      engine.stepTicks(1);
      const aircraft = engine.getState().aircraft.SIM101!;
      if (aircraft.phase === 'FINAL') {
        expect(
          Math.atan2(-aircraft.verticalSpeedMps, aircraft.groundSpeedMps),
        ).toBeCloseTo((3 * Math.PI) / 180, 8);
        expect(aircraft.airSpeedMps).toBe(initial.airSpeedMps);
        expect(aircraft.groundSpeedMps).toBe(initial.groundSpeedMps);
      }
      if (aircraft.phase === 'FLARE') {
        expect(aircraft.verticalSpeedMps).toBeGreaterThanOrEqual(
          previous.verticalSpeedMps,
        );
        expect(aircraft.verticalSpeedMps).toBeLessThan(0);
        expect(
          aircraft.verticalSpeedMps - previous.verticalSpeedMps,
        ).toBeLessThanOrEqual(0.19);
        flareSamples++;
      }
      previous = aircraft;
    }
    expect(flareSamples).toBe(20);
    expect(previous.flightMode).toBe('SURFACE');
    expect(previous.pose.position.upM).toBe(0);
    expect(previous.verticalSpeedMps).toBe(0);
  });
  it('climbs straight before a bank-limited go-around without slowing to taxi speed', () => {
    const engine = arrival(true);
    const config = createSyntheticArrivalConfig().arrival!;
    const speed = config.type.modeledApproachSpeedMps;
    const radius =
      speed ** 2 / (9.80665 * Math.tan(config.goAround.bankAngleRad));
    expect(radius).toBeGreaterThan(1400);
    engine.stepTicks(200);
    let previous = engine.getState().aircraft.SIM101!;
    expect(previous.pose.headingTrueRad).toBeCloseTo(Math.PI, 8);
    expect(previous.pose.position.eastM).toBeCloseTo(0, 8);
    expect(previous.pose.position.northM).toBeCloseTo(
      config.approachStart.northM - 20 * speed,
      8,
    );
    expect(previous.pose.position.upM).toBeCloseTo(
      config.approachStart.upM + 120,
      8,
    );
    for (let tick = 201; tick <= 834; tick++) {
      engine.stepTicks(1);
      const aircraft = engine.getState().aircraft.SIM101!;
      expect(aircraft.groundSpeedMps).toBe(speed);
      expect(aircraft.airSpeedMps).toBe(speed);
      expect(aircraft.verticalSpeedMps).toBe(6);
      expect(aircraft.pose.rollRad).toBeCloseTo((20 * Math.PI) / 180, 8);
      expect(
        aircraft.pose.headingTrueRad - previous.pose.headingTrueRad,
      ).toBeLessThanOrEqual((speed / radius) * 0.1 + 1e-9);
      expect(
        Math.hypot(
          aircraft.pose.position.eastM - previous.pose.position.eastM,
          aircraft.pose.position.northM - previous.pose.position.northM,
        ),
      ).toBeLessThanOrEqual(speed * 0.1 + 1e-6);
      previous = aircraft;
    }
    expect(previous.phase).toBe('EXITED');
  });
  it('replays the blocked go-around exactly at every playback rate', () => {
    const expected = arrival(true);
    expected.stepTicks(SYNTHETIC_ARRIVAL_DURATION_TICKS);
    for (const rate of [1, 2, 5, 10] as const) {
      const actual = arrival(true);
      actual.setRate(rate);
      actual.resume();
      for (
        let index = 0;
        index < SYNTHETIC_ARRIVAL_DURATION_TICKS / rate;
        index++
      )
        actual.advanceWallTime(100);
      expect(actual.getState()).toEqual(expected.getState());
    }
  });
  it('checks landing action, physical resource, direction assignment, and expiry', () => {
    const config = createSyntheticArrivalConfig();
    const coordinator = new RunwayCoordinator(
      config.runways!,
      config.conflictZones!,
      config.surface!.nodes,
      config.surface!.edges,
    );
    const engine = arrival();
    engine.stepTicks(1);
    const state = engine.getState();
    expect(
      coordinator.hasLandingClearance(state, state.aircraft.SIM101!, 'DEMO-19'),
    ).toBe(true);
    expect(
      coordinator.hasLandingClearance(state, state.aircraft.SIM101!, 'DEMO-01'),
    ).toBe(false);
    const reassigned = structuredClone(state);
    reassigned.aircraft.SIM101!.assignedRunwayDirectionId = 'DEMO-01';
    expect(
      coordinator.hasLandingClearance(
        reassigned,
        reassigned.aircraft.SIM101!,
        'DEMO-01',
      ),
    ).toBe(false);
    const id = state.aircraft.SIM101!.activeClearanceIds[0]!;
    for (const change of [
      { action: 'TAKEOFF' as const },
      { resourceId: 'OTHER' },
      { expiresTick: 1 },
      { status: 'REVOKED' as const },
    ]) {
      const modified = structuredClone(state);
      Object.assign(modified.clearances[id]!, change);
      expect(
        coordinator.hasLandingClearance(
          modified,
          modified.aircraft.SIM101!,
          'DEMO-19',
        ),
      ).toBe(false);
    }
  });
  it('holds a competing reciprocal booking until the arrival stops beyond the runway', () => {
    const engine = arrival();
    engine.scheduleRunwayReservation(100, {
      id: 'other',
      aircraftId: 'OP',
      runwayDirectionId: 'DEMO-01',
      durationTicks: 100,
      maxWaitTicks: SYNTHETIC_ARRIVAL_DURATION_TICKS,
    });
    engine.stepTicks(1318);
    expect(
      Object.values(engine.getState().reservations).some(
        (item) => item.aircraftId === 'OP',
      ),
    ).toBe(false);
    engine.stepTicks(1);
    expect(
      Object.values(engine.getState().reservations).find(
        (item) => item.aircraftId === 'OP',
      )?.startsTick,
    ).toBe(1319);
  });
  it('flies, lands, decelerates, turns and stops beyond full runway protection', () => {
    const engine = arrival();
    const config = createSyntheticArrivalConfig();
    let previous = engine.getState().aircraft.SIM101!;
    let vacated = false;
    for (let tick = 1; tick <= SYNTHETIC_ARRIVAL_DURATION_TICKS; tick++) {
      engine.stepTicks(1);
      const state = engine.getState(),
        aircraft = state.aircraft.SIM101!;
      expect(aircraft.pose.position.upM).toBeGreaterThanOrEqual(0);
      expect(
        Math.hypot(
          aircraft.pose.position.eastM - previous.pose.position.eastM,
          aircraft.pose.position.northM - previous.pose.position.northM,
        ),
      ).toBeLessThanOrEqual(
        config.arrival!.type.modeledApproachSpeedMps * 0.1 + 1e-6,
      );
      if (aircraft.phase === 'ROLLOUT') {
        expect(aircraft.pose.position.upM).toBe(0);
        expect(aircraft.airSpeedMps).toBe(0);
        expect(
          previous.groundSpeedMps - aircraft.groundSpeedMps,
        ).toBeLessThanOrEqual(config.arrival!.brakingMps2 * 0.1 + 1e-6);
      }
      if (
        aircraft.phase === 'FINAL' ||
        aircraft.phase === 'FLARE' ||
        aircraft.phase === 'ROLLOUT' ||
        aircraft.phase === 'RUNWAY_EXIT'
      ) {
        expect(
          Object.values(state.reservations).some(
            (item) =>
              item.aircraftId === aircraft.id && item.status === 'ACTIVE',
          ),
        ).toBe(true);
        expect(
          Object.values(state.clearances).some(
            (item) => item.action === 'LAND' && item.status === 'ACTIVE',
          ),
        ).toBe(true);
      }
      if (
        state.events.some(
          (event) => event.tick === tick && event.type === 'RUNWAY_VACATED',
        )
      ) {
        expect(Math.abs(aircraft.pose.position.eastM)).toBeGreaterThan(
          22.5 + Math.hypot(39.5 / 2, 35.8 / 2),
        );
        vacated = true;
      }
      previous = aircraft;
    }
    const state = engine.getState();
    expect(vacated).toBe(true);
    expect(state.aircraft.SIM101).toMatchObject({
      phase: 'TAXI_IN',
      groundSpeedMps: 0,
      waitReason: 'ROUTE_UNAVAILABLE',
      activeClearanceIds: [],
      activeReservationIds: [],
    });
    const endpoint = config.arrival!.exitEdges.at(-1)!.centerline.at(-1)!;
    expect(state.aircraft.SIM101!.pose.position.eastM).toBeCloseTo(
      endpoint.eastM,
      8,
    );
    expect(state.aircraft.SIM101!.pose.position.northM).toBeCloseTo(
      endpoint.northM,
      8,
    );
    expect(state.aircraft.SIM101!.pose.position.upM).toBe(0);
    expect(
      state.events
        .filter((event) =>
          [
            'FINAL_APPROACH_STARTED',
            'FLARE_STARTED',
            'TOUCHDOWN',
            'RUNWAY_EXIT_STARTED',
            'RUNWAY_VACATED',
            'ARRIVAL_SLICE_COMPLETED',
          ].includes(event.type),
        )
        .map((event) => event.type),
    ).toEqual([
      'FINAL_APPROACH_STARTED',
      'FLARE_STARTED',
      'TOUCHDOWN',
      'RUNWAY_EXIT_STARTED',
      'RUNWAY_VACATED',
      'ARRIVAL_SLICE_COMPLETED',
    ]);
    expect(
      Object.values(state.reservations).every(
        (item) => item.status === 'RELEASED',
      ),
    ).toBe(true);
  });
  it('goes around on a denied initial slot without touchdown or entering the protected ground strip', () => {
    const engine = arrival(true);
    const config = createSyntheticArrivalConfig();
    const poses = [];
    for (let tick = 1; tick <= SYNTHETIC_ARRIVAL_DURATION_TICKS; tick++) {
      engine.stepTicks(1);
      poses.push(engine.getState().aircraft.SIM101!.pose.position);
    }
    const state = engine.getState();
    expect(state.aircraft.SIM101!.phase).toBe('EXITED');
    expect(
      poses.every(
        (point) =>
          point.upM >= config.arrival!.approachStart.upM &&
          point.northM > 1500 + Math.hypot(39.5 / 2, 35.8 / 2),
      ),
    ).toBe(true);
    expect(
      state.events.some((event) => event.type === 'GO_AROUND_INITIATED'),
    ).toBe(true);
    expect(state.events.some((event) => event.type === 'TOUCHDOWN')).toBe(
      false,
    );
    expect(Object.values(state.clearances)).toEqual([]);
  });
  it.each([1, 2, 5, 10] as const)('replays exactly at %sx', (rate) => {
    const expected = arrival();
    expected.stepTicks(SYNTHETIC_ARRIVAL_DURATION_TICKS);
    const actual = arrival();
    actual.setRate(rate);
    actual.resume();
    for (
      let index = 0;
      index < SYNTHETIC_ARRIVAL_DURATION_TICKS / rate;
      index++
    )
      actual.advanceWallTime(100);
    expect(actual.getState()).toEqual(expected.getState());
  });
  it.each([
    'speed',
    'braking',
    'alignment',
    'runway',
    'exit',
    'short',
    'radius',
    'traffic',
    'bank',
    'climb',
    'goAroundDistance',
    'flare',
    'subtickFlare',
  ] as const)('rejects invalid arrival configuration %s', (failure) => {
    const config = createSyntheticArrivalConfig();
    if (failure === 'speed') config.arrival!.type.modeledApproachSpeedMps = NaN;
    if (failure === 'braking') config.arrival!.brakingMps2 = 100;
    if (failure === 'alignment') config.arrival!.approachStart.eastM = 10;
    if (failure === 'runway') config.arrival!.touchdownDistanceM = 1500;
    if (failure === 'exit') config.arrival!.exitEdges = [];
    if (failure === 'short') config.arrival!.approachStart.northM = 1510;
    if (failure === 'radius') config.arrival!.type.minGroundTurnRadiusM = 100;
    if (failure === 'bank') config.arrival!.goAround.bankAngleRad = Math.PI / 2;
    if (failure === 'climb') config.arrival!.type.modeledInitialClimbMps = 0;
    if (failure === 'goAroundDistance')
      config.arrival!.goAround.straightClimbSeconds = 60;
    if (failure === 'flare') config.arrival!.flareSeconds = 100;
    if (failure === 'subtickFlare') config.arrival!.flareSeconds = 0.01;
    if (failure === 'traffic')
      config.surface!.journeys = [
        {
          aircraftId: 'OTHER',
          callsign: 'OTHER',
          aircraftTypeId: config.arrival!.type.typeId,
          fromNodeId: 'ARRIVAL-EXIT',
          toNodeId: 'ARRIVAL-HOLD',
        },
      ];
    expect(() => new SimulationEngine(config)).toThrow();
  });
  it('loads and resets through the worker-facing session without scheduling crossing commands', () => {
    const session = new DebugSimulationSession();
    expect(
      session.handle({
        kind: 'LOAD_SCENARIO',
        scenarioId: 'SYNTHETIC-ARRIVAL-01',
      }).kind,
    ).toBe('SNAPSHOT');
    session.handle({ kind: 'SET_RATE', rate: 10 });
    session.handle({ kind: 'RESUME' });
    for (let index = 0; index < SYNTHETIC_ARRIVAL_DURATION_TICKS / 10; index++)
      session.pump(100);
    expect(session.snapshot().state.aircraft.SIM101!.phase).toBe('TAXI_IN');
    session.handle({ kind: 'RESET' });
    expect(session.snapshot().state.aircraft.SIM101!.pose.position.upM).toBe(
      createSyntheticArrivalConfig().arrival!.approachStart.upM,
    );
    expect(session.snapshot().crossingRequests).toEqual([]);
  });
});
