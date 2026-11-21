import { describe, expect, it } from 'vitest';
import {
  SeededRandom,
  SimulationClock,
  SimulationEngine,
} from '../packages/simulation/src/index.js';

const config = {
  scenarioId: 'TEST',
  airportDatasetId: 'synthetic',
  seed: 20261109,
};
function timeline(): SimulationEngine {
  const engine = new SimulationEngine(config);
  engine.schedule(20, { type: 'LATE' });
  engine.schedule(2, { type: 'NORMAL' });
  engine.schedule(2, { type: 'FIRST' }, -1);
  engine.schedule(2, { type: 'SECOND' }, -1);
  engine.schedule(1 + Math.floor(engine.nextRandom() * 100), {
    type: 'SEEDED',
  });
  return engine;
}

describe('seeded randomness', () => {
  it('has a stable known sequence, including seed zero', () => {
    const random = new SeededRandom(0);
    expect(random.next()).toBe(0.26642920868471265);
    expect(random.next()).toBe(0.0003297457005828619);
  });

  it('continues from saved RNG state', () => {
    const random = new SeededRandom(42);
    random.next();
    const restored = new SeededRandom(random.state);
    expect(Array.from({ length: 100 }, () => restored.next())).toEqual(
      Array.from({ length: 100 }, () => random.next()),
    );
  });

  it.each([-1, 0.5, NaN, Infinity, 4294967296])(
    'rejects invalid seed %s',
    (seed) => {
      expect(() => new SeededRandom(seed)).toThrow(RangeError);
    },
  );
});

describe('fixed clock', () => {
  it('does not lose a boundary tick when wall time arrives in fractional chunks', () => {
    const clock = new SimulationClock();
    clock.resume();
    for (let i = 0; i < 1000; i++) clock.advanceWallTime(0.1);
    expect(clock.tick).toBe(1);
    expect(clock.advanceWallTime(99)).toBe(0);
    expect(clock.advanceWallTime(1)).toBe(1);
  });

  it('starts paused and allows explicit stepping', () => {
    const clock = new SimulationClock();
    expect(clock.paused).toBe(true);
    clock.advanceWallTime(1000);
    expect(clock.tick).toBe(0);
    clock.step(1);
    expect(clock.tick).toBe(1);
  });

  it('retains partial ticks across frames, pauses, and rate changes', () => {
    const clock = new SimulationClock();
    clock.resume();
    expect(clock.advanceWallTime(25)).toBe(0);
    clock.pause();
    expect(clock.advanceWallTime(5000)).toBe(0);
    clock.setRate(5);
    clock.resume();
    expect(clock.advanceWallTime(15)).toBe(1);
    expect(clock.tick).toBe(1);
  });

  it.each([-1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid step %s atomically',
    (ticks) => {
      const clock = new SimulationClock();
      expect(() => clock.step(ticks)).toThrow(RangeError);
      expect(clock.tick).toBe(0);
    },
  );

  it('rejects invalid wall time, rates, and tick overflow', () => {
    const clock = new SimulationClock();
    expect(() => clock.advanceWallTime(-1)).toThrow();
    expect(() => clock.advanceWallTime(NaN)).toThrow();
    // Exercise untyped worker/JSON callers as well as TypeScript callers.
    // @ts-expect-error unsupported rate
    expect(() => clock.setRate(3)).toThrow();
    clock.step(Number.MAX_SAFE_INTEGER);
    expect(() => clock.step(1)).toThrow();
    expect(clock.tick).toBe(Number.MAX_SAFE_INTEGER);
  });
});

describe('engine timeline', () => {
  it('orders by tick, priority, then insertion and assigns stable IDs', () => {
    const engine = timeline();
    engine.stepTicks(2);
    const events = engine.getState().events;
    expect(events.map((event) => event.type)).toEqual([
      'FIRST',
      'SECOND',
      'NORMAL',
    ]);
    expect(
      events.map((event) => [event.id, event.tick, event.sequence]),
    ).toEqual([
      ['event-0', 2, 0],
      ['event-1', 2, 1],
      ['event-2', 2, 2],
    ]);
  });

  it.each([1, 2, 5, 10] as const)(
    'replays identically at %sx and explicit stepping',
    (rate) => {
      const reference = timeline();
      reference.stepTicks(100);
      const engine = timeline();
      engine.setRate(rate);
      engine.resume();
      for (let i = 0; i < 100 / rate; i++) engine.advanceWallTime(100);
      expect(engine.getState()).toEqual(reference.getState());
      expect(JSON.stringify(engine.getState().events)).toBe(
        JSON.stringify(reference.getState().events),
      );
    },
  );

  it('does not let callers mutate scheduled payloads or returned state', () => {
    const engine = new SimulationEngine(config);
    const event = { type: 'TEST', details: { value: 1 } };
    engine.schedule(1, event);
    event.details.value = 999;
    engine.stepTicks(1);
    const snapshot = engine.getState();
    snapshot.events[0]!.details!.value = 55;
    snapshot.events.length = 0;
    expect(engine.getState().events[0]!.details).toEqual({ value: 1 });
    expect(engine.getState().tick).toBe(1);
  });

  it('holds while paused and permits an explicit step without resuming', () => {
    const engine = timeline();
    engine.advanceWallTime(10000);
    expect(engine.getState().events).toHaveLength(0);
    engine.stepTicks(2);
    expect(engine.paused).toBe(true);
    expect(engine.getState().events).toHaveLength(3);
  });

  it('rejects past/current events and invalid scheduling inputs', () => {
    const engine = new SimulationEngine(config);
    expect(() => engine.schedule(0, { type: 'TEST' })).toThrow();
    expect(() => engine.schedule(1.5, { type: 'TEST' })).toThrow();
    expect(() => engine.schedule(1, { type: '' })).toThrow();
    expect(() => engine.schedule(1, { type: 'TEST' }, NaN)).toThrow();
    engine.stepTicks(5);
    expect(() => engine.schedule(4, { type: 'TEST' })).toThrow();
    expect(engine.getState().events).toHaveLength(0);
  });
});
