import { describe, expect, it } from 'vitest';
import type { AircraftInstance, WorldState } from '../src/contracts.js';
import { SimulationEngine } from '../packages/simulation/src/engine.js';
import type { EngineConfiguration } from '../packages/simulation/src/engine.js';
import { goAroundRadiusM } from '../packages/simulation/src/arrival.js';
import {
  getFlights,
  MIN_AIRBORNE_SPACING_M,
} from '../packages/simulation/src/flights.js';
import type { FlightConfiguration } from '../packages/simulation/src/flights.js';
import { createSyntheticDepartureConfig } from '../packages/simulation/src/synthetic-departure.js';
import {
  createSyntheticTrafficConfig,
  SYNTHETIC_TRAFFIC_DURATION_TICKS,
} from '../packages/simulation/src/synthetic-traffic.js';
import { distance } from '../packages/simulation/src/taxi-path.js';
import { DebugSimulationSession } from '../packages/simulation/src/debug-session.js';

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
function editable() {
  return structuredClone(
    createSyntheticTrafficConfig(),
  ) as Mutable<EngineConfiguration> & {
    flights: Mutable<FlightConfiguration>[];
  };
}
const tickOf = (state: WorldState, id: string, type: string) =>
  state.events.find((event) => event.aircraftId === id && event.type === type)
    ?.tick;
/** Phases in which an aircraft is on, or committed to, the runway. */
const runwayPhases = new Set([
  'FINAL',
  'FLARE',
  'ROLLOUT',
  'RUNWAY_EXIT',
  'LINE_UP',
  'TAKEOFF_ROLL',
]);

// These simulate up to 28 minutes of traffic, which can exceed the default 5 s on CI.
describe('multiple sequenced flights', { timeout: 30_000 }, () => {
  it('completes every lifecycle with continuous motion, separation, and exclusive resources', () => {
    const config = createSyntheticTrafficConfig();
    const engine = new SimulationEngine(config);
    const type = getFlights(config)[0]!.arrival.type;
    const footprintM = Math.hypot(type.lengthM, type.wingspanM);
    const zones = new Map(
      config.conflictZones!.map((zone) => [zone.id, zone.incompatibleWith]),
    );
    const stepTicks = 5;
    // Collected and asserted once: an assertion per sampled pair dominates the run.
    const violations: string[] = [];
    let previous: Record<string, AircraftInstance> = {};
    let mostAtOnce = 0,
      closestSurfaceM = Infinity,
      closestAirborneM = Infinity;
    for (
      let tick = 0;
      tick < SYNTHETIC_TRAFFIC_DURATION_TICKS;
      tick += stepTicks
    ) {
      engine.stepTicks(stepTicks);
      const state = engine.getState();
      const present = Object.values(state.aircraft).filter(
        (item) => item.phase !== 'EXITED',
      );
      mostAtOnce = Math.max(mostAtOnce, present.length);
      for (const aircraft of present) {
        const before = previous[aircraft.id];
        if (
          before &&
          !(
            distance(aircraft.pose.position, before.pose.position) <=
            75 * stepTicks * 0.1
          )
        )
          violations.push(`${state.tick}: ${aircraft.id} jumped`);
      }
      present.forEach((a, index) => {
        for (const b of present.slice(index + 1)) {
          const apart = distance(a.pose.position, b.pose.position);
          if (a.flightMode === 'AIR' && b.flightMode === 'AIR')
            closestAirborneM = Math.min(closestAirborneM, apart);
          else if (a.flightMode !== 'AIR' && b.flightMode !== 'AIR')
            closestSurfaceM = Math.min(closestSurfaceM, apart);
          else if (!(apart > footprintM))
            violations.push(`${state.tick}: ${a.id} and ${b.id} too close`);
        }
      });
      if (present.filter((item) => runwayPhases.has(item.phase)).length > 1)
        violations.push(`${state.tick}: runway shared`);
      const stands = present.flatMap((item) => item.assignedStandId ?? []);
      if (new Set(stands).size !== stands.length)
        violations.push(`${state.tick}: stand shared`);
      const active = Object.values(state.reservations).filter(
        (item) => item.status === 'ACTIVE',
      );
      for (const a of active)
        for (const b of active)
          if (
            a.aircraftId !== b.aircraftId &&
            (a.resourceId === b.resourceId ||
              zones.get(a.resourceId)!.includes(b.resourceId))
          )
            violations.push(
              `${state.tick}: ${a.resourceId} conflicts with ${b.resourceId}`,
            );
      previous = state.aircraft;
    }
    expect(violations).toEqual([]);
    expect(mostAtOnce).toBe(3);
    expect(closestSurfaceM).toBeGreaterThan(footprintM);
    expect(closestAirborneM).toBeGreaterThanOrEqual(MIN_AIRBORNE_SPACING_M);

    const state = engine.getState();
    expect(Object.keys(state.aircraft).sort()).toEqual([
      'SIM101',
      'SIM202',
      'SIM303',
    ]);
    for (const aircraft of Object.values(state.aircraft)) {
      expect(aircraft.phase).toBe('EXITED');
      expect(aircraft.activeReservationIds).toEqual([]);
      expect(aircraft.activeClearanceIds).toEqual([]);
    }
    expect(
      Object.values(state.reservations).every(
        (item) => item.status === 'RELEASED',
      ),
    ).toBe(true);
    expect(
      state.events.some((event) => event.type === 'GO_AROUND_INITIATED'),
    ).toBe(false);
  });

  it('starts empty and admits each flight only when it is due', () => {
    const engine = new SimulationEngine(createSyntheticTrafficConfig());
    expect(engine.getState().aircraft).toEqual({});
    engine.stepTicks(1);
    expect(Object.keys(engine.getState().aircraft)).toEqual(['SIM101']);
    engine.stepTicks(748);
    expect(Object.keys(engine.getState().aircraft)).toEqual(['SIM101']);
    engine.stepTicks(1);
    const { aircraft } = engine.getState();
    expect(Object.keys(aircraft)).toEqual(['SIM101', 'SIM202']);
    expect(aircraft.SIM202).toMatchObject({
      phase: 'APPROACH',
      phaseSinceTick: 750,
    });
  });

  it('flies a level holding pattern back to the fix until the runway is free', () => {
    const config = createSyntheticTrafficConfig();
    const engine = new SimulationEngine(config);
    const { arrival } = getFlights(config)[1]!;
    const fix = arrival.approachStart;
    engine.stepTicks(751);
    const started = engine.getState();
    expect(started.aircraft.SIM202).toMatchObject({
      phase: 'ARRIVAL_SEQUENCING',
      waitReason: 'RUNWAY_SLOT',
    });
    const decision = started.events
      .filter(
        (event) =>
          event.aircraftId === 'SIM202' && event.type === 'AIRCRAFT_HOLDING',
      )
      .at(-1)!.details!.nextDecisionTick as number;
    let farthest = 0;
    while (engine.tick < decision - 1) {
      engine.stepTicks(1);
      const { pose, groundSpeedMps } = engine.getState().aircraft.SIM202!;
      expect(pose.position.upM).toBe(fix.upM);
      expect(groundSpeedMps).toBe(arrival.type.modeledApproachSpeedMps);
      farthest = Math.max(farthest, distance(pose.position, fix));
    }
    const { pose } = engine.getState().aircraft.SIM202!;
    expect(distance(pose.position, fix)).toBeLessThan(1e-6);
    expect(Math.sin(pose.headingTrueRad - Math.PI)).toBeCloseTo(0, 9);
    expect(farthest).toBeGreaterThan(2 * goAroundRadiusM(arrival));
    expect(farthest).toBeLessThan(2.5 * goAroundRadiusM(arrival));
  });

  it('does not clear a landing while the runway exit is still occupied', () => {
    const engine = new SimulationEngine(createSyntheticTrafficConfig());
    engine.stepTicks(SYNTHETIC_TRAFFIC_DURATION_TICKS);
    const state = engine.getState();
    const refused = state.events.filter(
      (event) => event.reasonCode === 'RUNWAY_EXIT_OCCUPIED',
    );
    expect(refused.map((event) => event.aircraftId)).toEqual([
      'SIM202',
      'SIM303',
    ]);
    for (const event of refused) {
      const held = Object.values(state.reservations).find(
        (item) =>
          item.resourceId === 'RUNWAY_EXIT_HOLD' &&
          item.startsTick < event.tick &&
          state.events.some(
            (later) =>
              later.type === 'RESERVATION_RELEASED' &&
              later.resourceId === 'RUNWAY_EXIT_HOLD' &&
              later.aircraftId === item.aircraftId &&
              later.tick >= event.tick,
          ),
      );
      expect(held?.aircraftId).not.toBe(event.aircraftId);
      expect(held).toBeDefined();
    }
  });

  it('reuses a stand only after the previous aircraft has left it', () => {
    const config = editable();
    config.flights[1] = {
      ...config.flights[1]!,
      ...structuredClone({
        arrivalGround: config.flights[0]!.arrivalGround!,
        turnaroundPushback: config.flights[0]!.turnaroundPushback!,
      }),
    };
    // Extend servicing so the second arrival is waiting before the stand frees.
    config.flights[0]!.turnaroundPushback!.tasks[0]!.durationTicks = 4000;
    const engine = new SimulationEngine(config);
    engine.stepTicks(5600);
    const waiting = engine.getState().aircraft.SIM202!;
    expect(waiting).toMatchObject({
      phase: 'TAXI_IN',
      waitReason: 'STAND_UNAVAILABLE',
      groundSpeedMps: 0,
    });
    engine.stepTicks(8000);
    const state = engine.getState();
    const vacated = tickOf(state, 'SIM101', 'STAND_VACATED')!;
    expect(tickOf(state, 'SIM202', 'STAND_ASSIGNED')).toBeGreaterThan(vacated);
    expect(tickOf(state, 'SIM202', 'AIRCRAFT_PARKED')).toBeDefined();
  });

  it('delays entry while the approach fix is occupied, then keeps its spacing', () => {
    const config = editable();
    config.flights[1]!.arrival.sequencing!.entryTick = 5;
    const engine = new SimulationEngine(config);
    engine.stepTicks(1000);
    const state = engine.getState();
    expect(tickOf(state, 'SIM202', 'ARRIVAL_ENTRY_DELAYED')).toBe(5);
    expect(
      state.events.filter((event) => event.type === 'ARRIVAL_ENTRY_DELAYED'),
    ).toHaveLength(1);
    const { arrival } = config.flights[0]!;
    const spacingM =
      goAroundRadiusM(arrival as FlightConfiguration['arrival']) +
      arrival.sequencing!.separationM;
    expect(
      tickOf(state, 'SIM202', 'ARRIVAL_ENTERED')! * 0.1,
    ).toBeGreaterThanOrEqual(spacingM / arrival.type.modeledApproachSpeedMps);
  });

  it.each([1, 2, 5, 10] as const)(
    'replays identically at %sx regardless of configured flight order',
    (rate) => {
      const run = (config: EngineConfiguration) => {
        const engine = new SimulationEngine(config);
        engine.setRate(rate);
        engine.resume();
        while (engine.tick < 9000) engine.advanceWallTime(1000);
        return engine;
      };
      const reference = new SimulationEngine(createSyntheticTrafficConfig());
      const reversed = editable();
      reversed.flights.reverse();
      const actual = run(reversed as EngineConfiguration);
      reference.stepTicks(actual.tick);
      expect(actual.getState()).toEqual(reference.getState());
    },
  );

  it('keeps a lone flight on the same timing in list or inline form', () => {
    const { arrival, arrivalGround, turnaroundPushback, ...rest } =
      createSyntheticDepartureConfig();
    const { departureGround, departure, ...shared } = rest;
    const listed = new SimulationEngine({
      ...shared,
      flights: [
        {
          arrival: arrival!,
          arrivalGround: arrivalGround!,
          turnaroundPushback: turnaroundPushback!,
          departureGround: departureGround!,
          departure: departure!,
        },
      ],
    });
    const inline = new SimulationEngine(createSyntheticDepartureConfig());
    listed.stepTicks(7200);
    inline.stepTicks(7200);
    expect(listed.getState()).toEqual(inline.getState());
  });

  it('resets to an empty airport and rejects crossing requests', () => {
    const session = new DebugSimulationSession('SYNTHETIC-TRAFFIC-01');
    const initial = session.snapshot();
    for (let index = 0; index < 100; index++)
      session.handle({ kind: 'STEP', ticks: 10 });
    expect(Object.keys(session.snapshot().state.aircraft)).toHaveLength(2);
    expect(
      session.handle({ kind: 'REQUEST_CROSSING', aircraftId: 'SIM101' }).kind,
    ).toBe('ERROR');
    session.handle({ kind: 'RESET' });
    expect(session.snapshot().state).toEqual(initial.state);
  });
});

describe('unsafe traffic configurations', () => {
  const cases: [
    string,
    string,
    (config: ReturnType<typeof editable>) => void,
  ][] = [
    [
      'duplicate aircraft',
      'unique aircraft IDs',
      (c) => (c.flights[1]!.arrival.aircraftId = 'SIM101'),
    ],
    [
      'an unsequenced flight',
      'require arrival sequencing',
      (c) => delete c.flights[1]!.arrival.sequencing,
    ],
    [
      'different approach fixes',
      'must share one runway direction',
      (c) => {
        const { arrival } = c.flights[1]!;
        arrival.approachStart = {
          ...arrival.approachStart,
          northM: arrival.approachStart.northM + 500,
        };
      },
    ],
    [
      'separate exit hold zones',
      'must share one runway direction',
      (c) => {
        c.conflictZones!.push({
          id: 'OTHER',
          kind: 'RUNWAY_EXIT_HOLD',
          incompatibleWith: [],
        });
        c.flights[1]!.arrival.sequencing!.exitHoldZoneId = 'OTHER';
      },
    ],
    [
      'an approach zone of the wrong kind',
      'needs a APPROACH_FIX zone',
      (c) =>
        (c.flights[1]!.arrival.sequencing!.approachZoneId = 'ARRIVAL_TAXILANE'),
    ],
    [
      'too little spacing',
      'below the modeled minimum',
      (c) => (c.flights[1]!.arrival.sequencing!.separationM = 200),
    ],
    [
      'spacing that reaches the runway',
      'clear of the runway',
      (c) => (c.flights[1]!.arrival.sequencing!.separationM = 7000),
    ],
    [
      'one stand with two clearance zones',
      'shared stand must use one clearance zone',
      (c) => (c.flights[1]!.arrivalGround!.stand.id = 'DEMO-A1'),
    ],
    [
      'two stands with one clearance zone',
      'Different stands need different clearance zones',
      (c) =>
        (c.flights[1]!.arrivalGround!.stand.clearanceZoneId =
          'ARRIVAL_STAND_A1'),
    ],
    [
      'departures that exit near the approach fix',
      'too close to opposite-direction departures',
      (c) => {
        for (const { departure } of c.flights)
          departure!.exitDistanceBeyondRunwayM = 6000;
      },
    ],
    [
      'inline and listed flights together',
      'either one inline flight or a flight list',
      (c) => (c.arrival = c.flights[0]!.arrival),
    ],
    [
      'a stage without its predecessor',
      'requires turnaround/pushback',
      (c) => delete c.flights[1]!.turnaroundPushback,
    ],
  ];
  it.each(cases)('rejects %s', (_name, message, change) => {
    const config = editable();
    change(config);
    expect(() => new SimulationEngine(config as EngineConfiguration)).toThrow(
      message,
    );
  });
});
