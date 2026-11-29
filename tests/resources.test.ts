import { describe, expect, it } from 'vitest';
import {
  ResourceArbiter,
  SeededRandom,
  SimulationEngine,
} from '../packages/simulation/src/index.js';
import type { ResourceRequest } from '../packages/simulation/src/index.js';
import type { ConflictZone } from '../src/contracts.js';

const zones: ConflictZone[] = [
  { id: 'RUNWAY', kind: 'RUNWAY_PROTECTED', incompatibleWith: ['CROSSING'] },
  { id: 'CROSSING', kind: 'RUNWAY_CROSSING', incompatibleWith: [] },
  { id: 'TAXI', kind: 'TAXILANE', incompatibleWith: [] },
];
const request = (
  id: string,
  resourceIds: string[] = ['RUNWAY'],
  extra: Partial<ResourceRequest> = {},
): ResourceRequest => ({
  id,
  aircraftId: id,
  resourceIds,
  requestedTick: 0,
  priority: 0,
  startsTick: 0,
  endsTick: 10,
  ...extra,
});

describe('atomic resource arbiter', () => {
  it('partially releases a bundle atomically while retaining the remaining occupancy claim', () => {
    const arbiter = new ResourceArbiter(zones);
    arbiter.reserveBatch([
      request('owner', ['RUNWAY', 'TAXI'], { retainUntilReleased: true }),
    ]);
    const before = arbiter.getReservations();
    expect(() =>
      arbiter.releaseResources('owner', ['TAXI', 'MISSING']),
    ).toThrow();
    expect(arbiter.getReservations()).toEqual(before);
    expect(() => arbiter.releaseResources('owner', ['TAXI', 'TAXI'])).toThrow();
    expect(
      arbiter
        .releaseResources('owner', ['TAXI'])
        .map((item) => item.resourceId),
    ).toEqual(['TAXI']);
    expect(
      arbiter
        .reserveBatch([request('lane', ['TAXI']), request('stand', ['RUNWAY'])])
        .map((item) => item.granted),
    ).toEqual([true, false]);
    expect(
      arbiter.releaseRequest('owner').map((item) => item.resourceId),
    ).toEqual(['RUNWAY']);
  });
  it('arbitrates by priority, age, aircraft ID, and request ID independent of submission order', () => {
    const inputs = [
      request('last', ['RUNWAY'], { aircraftId: 'A', requestedTick: 1 }),
      request('older', ['RUNWAY'], { aircraftId: 'Z' }),
      request('priority', ['RUNWAY'], { priority: -1 }),
    ].map((input) => ({ ...input, startsTick: 2 }));
    const first = new ResourceArbiter(zones);
    const second = new ResourceArbiter(zones);
    first.advanceTo(2);
    second.advanceTo(2);
    expect(first.reserveBatch(inputs)).toEqual(
      second.reserveBatch([...inputs].reverse()),
    );
    expect(first.getReservations().map((item) => item.requestId)).toEqual([
      'priority',
    ]);
    const tie = new ResourceArbiter(zones);
    const decisions = tie.reserveBatch([
      request('Z'),
      request('B', ['RUNWAY'], { aircraftId: 'A' }),
      request('A'),
    ]);
    expect(decisions.map((item) => [item.requestId, item.granted])).toEqual([
      ['A', true],
      ['B', false],
      ['Z', false],
    ]);
  });

  it('does not retain a partial bundle after denial', () => {
    const arbiter = new ResourceArbiter(zones);
    arbiter.reserveBatch([request('owner')]);
    expect(
      arbiter.reserveBatch([request('blocked', ['TAXI', 'RUNWAY'])])[0]!
        .granted,
    ).toBe(false);
    expect(arbiter.reserveBatch([request('taxi', ['TAXI'])])[0]!.granted).toBe(
      true,
    );
    expect(
      arbiter.getReservations().some((item) => item.requestId === 'blocked'),
    ).toBe(false);
  });

  it.each([
    ['RUNWAY', 'CROSSING'],
    ['CROSSING', 'RUNWAY'],
  ])('blocks asymmetric declared conflict %s → %s', (first, second) => {
    const arbiter = new ResourceArbiter(zones);
    arbiter.reserveBatch([request('owner', [first])]);
    expect(arbiter.reserveBatch([request('other', [second])])[0]!.granted).toBe(
      false,
    );
  });

  it('allows nonoverlapping future bookings and rejects overlaps', () => {
    const arbiter = new ResourceArbiter(zones);
    expect(
      arbiter.reserveBatch([
        request('A', ['RUNWAY'], { startsTick: 5, endsTick: 10 }),
      ])[0]!.granted,
    ).toBe(true);
    expect(
      arbiter.reserveBatch([
        request('B', ['RUNWAY'], { startsTick: 10, endsTick: 20 }),
      ])[0]!.granted,
    ).toBe(true);
    expect(
      arbiter.reserveBatch([
        request('C', ['CROSSING'], { startsTick: 9, endsTick: 11 }),
      ])[0]!.granted,
    ).toBe(false);
    expect(arbiter.getReservations().map((item) => item.status)).toEqual([
      'SCHEDULED',
      'SCHEDULED',
    ]);
    expect(arbiter.advanceTo(5).map((item) => item.status)).toEqual(['ACTIVE']);
    expect(arbiter.advanceTo(10).map((item) => item.status)).toEqual([
      'EXPIRED',
      'ACTIVE',
    ]);
  });

  it('releases all resources in a bundle, permits retry, and makes repeated release harmless', () => {
    const arbiter = new ResourceArbiter(zones);
    arbiter.reserveBatch([request('A', ['RUNWAY', 'TAXI'])]);
    expect(arbiter.reserveBatch([request('B')])[0]!.granted).toBe(false);
    expect(arbiter.releaseRequest('A')).toHaveLength(2);
    expect(arbiter.releaseRequest('A')).toEqual([]);
    expect(arbiter.reserveBatch([request('B')])[0]!.granted).toBe(true);
    expect(() => arbiter.releaseRequest('unknown')).toThrow();
  });

  it('expires at the exact end tick and grants a waiting claim', () => {
    const arbiter = new ResourceArbiter(zones);
    arbiter.reserveBatch([request('A')]);
    expect(arbiter.advanceTo(9)).toEqual([]);
    expect(arbiter.advanceTo(10)[0]!.status).toBe('EXPIRED');
    expect(
      arbiter.reserveBatch([
        request('B', ['RUNWAY'], { startsTick: 10, endsTick: 11 }),
      ])[0]!.granted,
    ).toBe(true);
    expect(() => arbiter.advanceTo(9)).toThrow();
  });

  it('rejects corrupt zones and validates the full batch before granting anything', () => {
    expect(() => new ResourceArbiter([zones[0]!])).toThrow();
    expect(() => new ResourceArbiter([zones[1]!, zones[1]!])).toThrow();
    const arbiter = new ResourceArbiter(zones);
    expect(() =>
      arbiter.reserveBatch([request('A'), request('B', ['missing'])]),
    ).toThrow();
    expect(arbiter.getReservations()).toEqual([]);
    expect(() => arbiter.reserveBatch([request('A'), request('A')])).toThrow();
    expect(arbiter.getReservations()).toEqual([]);
  });

  it.each([
    { resourceIds: [] },
    { resourceIds: ['RUNWAY', 'RUNWAY'] },
    { endsTick: 0 },
    { startsTick: -1 },
    { requestedTick: 1 },
    { priority: NaN },
    { id: '' },
    { aircraftId: '' },
    { endsTick: Infinity },
    { startsTick: 0.5 },
  ])('rejects invalid request %j', (extra) => {
    const arbiter = new ResourceArbiter(zones);
    expect(() =>
      arbiter.reserveBatch([request('A', ['RUNWAY'], extra)]),
    ).toThrow();
    expect(arbiter.getReservations()).toEqual([]);
  });

  it('protects internal allocations and zone definitions against caller mutation', () => {
    const input = structuredClone(zones);
    const arbiter = new ResourceArbiter(input);
    input[0]!.incompatibleWith = [];
    const result = arbiter.reserveBatch([request('A')])[0]!;
    if (!result.granted) throw new Error('Expected grant');
    result.reservations[0]!.status = 'RELEASED';
    arbiter.getReservations()[0]!.status = 'RELEASED';
    expect(arbiter.reserveBatch([request('B', ['CROSSING'])])[0]!.granted).toBe(
      false,
    );
    expect(() => arbiter.reserveBatch([request('A')])).toThrow();
  });

  it('keeps incompatible intervals disjoint over varied request order and repeated cycles', () => {
    const random = new SeededRandom(22);
    const arbiter = new ResourceArbiter(zones);
    for (let cycle = 0; cycle < 100; cycle++) {
      const tick = cycle * 10;
      arbiter.advanceTo(tick);
      const inputs = Array.from({ length: 8 }, (_, index) =>
        request(
          `${cycle}-${index}`,
          [random.next() < 0.5 ? 'RUNWAY' : 'CROSSING'],
          {
            requestedTick: tick,
            startsTick: tick,
            endsTick: tick + 10,
            priority: Math.floor(random.next() * 3),
          },
        ),
      );
      const decisions = arbiter.reserveBatch(inputs.reverse());
      expect(decisions.filter((item) => item.granted)).toHaveLength(1);
      expect(
        arbiter.getReservations().filter((item) => item.status === 'ACTIVE'),
      ).toHaveLength(1);
    }
    arbiter.advanceTo(1000);
    expect(
      arbiter.getReservations().every((item) => item.status === 'EXPIRED'),
    ).toBe(true);
  });
});

const engineConfig = {
  scenarioId: 'RESOURCE-TEST',
  airportDatasetId: 'synthetic',
  seed: 0,
  conflictZones: zones,
};
function contention(reverse = false): SimulationEngine {
  const engine = new SimulationEngine(engineConfig);
  for (const aircraftId of reverse ? ['B', 'A'] : ['A', 'B']) {
    engine.scheduleResourceRequest(1, {
      id: aircraftId,
      aircraftId,
      resourceIds: ['RUNWAY'],
      durationTicks: 30,
    });
  }
  engine.scheduleResourceRelease(10, 'A');
  return engine;
}

describe('resource tick integration', () => {
  it('logs one wait and automatically grants after release on the same tick', () => {
    const engine = contention();
    engine.stepTicks(10);
    expect(
      engine
        .getState()
        .events.map((event) => [event.tick, event.aircraftId, event.type]),
    ).toEqual([
      [1, 'A', 'RESERVATION_GRANTED'],
      [1, 'B', 'RESOURCE_REQUEST_WAITING'],
      [10, 'A', 'RESERVATION_RELEASED'],
      [10, 'B', 'RESERVATION_GRANTED'],
    ]);
    expect(
      Object.values(engine.getState().reservations).map((item) => item.status),
    ).toEqual(['RELEASED', 'ACTIVE']);
    expect(engine.getState().clearances).toEqual({});
  });

  it.each([1, 2, 5, 10] as const)(
    'reproduces state and logs at %sx with reversed submission',
    (rate) => {
      const reference = contention();
      reference.stepTicks(50);
      const engine = contention(true);
      engine.setRate(rate);
      engine.resume();
      for (let index = 0; index < 50 / rate; index++)
        engine.advanceWallTime(100);
      expect(engine.getState()).toEqual(reference.getState());
    },
  );

  it('retries after expiry without an explicit release', () => {
    const engine = new SimulationEngine(engineConfig);
    for (const aircraftId of ['A', 'B'])
      engine.scheduleResourceRequest(1, {
        id: aircraftId,
        aircraftId,
        resourceIds: ['RUNWAY'],
        durationTicks: 2,
      });
    engine.stepTicks(3);
    expect(
      engine
        .getState()
        .events.slice(-2)
        .map((event) => [event.tick, event.type]),
    ).toEqual([
      [3, 'RESERVATION_EXPIRED'],
      [3, 'RESERVATION_GRANTED'],
    ]);
  });

  it('times out a waiter once and never grants it afterwards', () => {
    const engine = new SimulationEngine(engineConfig);
    engine.scheduleResourceRequest(1, {
      id: 'A',
      aircraftId: 'A',
      resourceIds: ['RUNWAY'],
      durationTicks: 10,
    });
    engine.scheduleResourceRequest(1, {
      id: 'B',
      aircraftId: 'B',
      resourceIds: ['RUNWAY'],
      durationTicks: 1,
      maxWaitTicks: 1,
    });
    engine.stepTicks(20);
    expect(
      engine
        .getState()
        .events.filter((event) => event.aircraftId === 'B')
        .map((event) => [event.tick, event.type]),
    ).toEqual([
      [1, 'RESOURCE_REQUEST_WAITING'],
      [3, 'RESOURCE_REQUEST_TIMED_OUT'],
    ]);
  });

  it('permits a grant exactly on the wait deadline', () => {
    const engine = new SimulationEngine(engineConfig);
    engine.scheduleResourceRequest(1, {
      id: 'A',
      aircraftId: 'A',
      resourceIds: ['RUNWAY'],
      durationTicks: 1,
    });
    engine.scheduleResourceRequest(1, {
      id: 'B',
      aircraftId: 'B',
      resourceIds: ['RUNWAY'],
      durationTicks: 1,
      maxWaitTicks: 1,
    });
    engine.stepTicks(2);
    expect(engine.getState().events.at(-1)?.type).toBe('RESERVATION_GRANTED');
    expect(engine.getState().events.at(-1)?.aircraftId).toBe('B');
  });

  it('rejects invalid scheduling before tick advancement', () => {
    const engine = contention();
    const before = engine.getState();
    expect(() =>
      engine.scheduleResourceRequest(2, {
        id: 'C',
        aircraftId: 'C',
        resourceIds: ['missing'],
        durationTicks: 1,
      }),
    ).toThrow();
    expect(() =>
      engine.scheduleResourceRequest(2, {
        id: 'A',
        aircraftId: 'C',
        resourceIds: ['RUNWAY'],
        durationTicks: 1,
      }),
    ).toThrow();
    expect(() =>
      engine.scheduleResourceRequest(2, {
        id: 'C',
        aircraftId: 'C',
        resourceIds: ['RUNWAY'],
        durationTicks: 0,
      }),
    ).toThrow();
    expect(() => engine.scheduleResourceRelease(2, 'unknown')).toThrow();
    expect(engine.getState()).toEqual(before);
    engine.scheduleResourceRelease(1, 'B');
    engine.stepTicks(1);
    expect(engine.getState().events[0]!.reasonCode).toBe('REQUEST_NOT_GRANTED');
  });

  it('does not process resource requests while paused except on explicit step', () => {
    const engine = contention();
    engine.advanceWallTime(10000);
    expect(engine.getState().reservations).toEqual({});
    engine.stepTicks(1);
    expect(Object.values(engine.getState().reservations)).toHaveLength(1);
  });
});
