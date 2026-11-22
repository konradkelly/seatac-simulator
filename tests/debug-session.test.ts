import { describe, expect, it } from 'vitest';
import { DebugSimulationSession } from '../packages/simulation/src/debug-session.js';
import { SimulationEngine } from '../packages/simulation/src/engine.js';
import { createSyntheticSurfaceConfig } from '../packages/simulation/src/synthetic-surface.js';
import { toScene, toSceneHeading } from '../apps/web/src/coordinates.js';

describe('worker session command boundary', () => {
  it('starts paused; explicit steps advance fixed ticks and reset restores initial state', () => {
    const session = new DebugSimulationSession();
    const initial = session.snapshot();
    expect(initial.paused).toBe(true);
    expect(session.pump(1000).state.tick).toBe(0);
    session.handle({ kind: 'STEP', ticks: 1 });
    expect(session.snapshot().state.tick).toBe(1);
    session.handle({ kind: 'STEP', ticks: 10 });
    expect(session.snapshot().state.tick).toBe(11);
    session.handle({ kind: 'SET_RATE', rate: 10 });
    session.handle({ kind: 'RESET' });
    const reset = session.snapshot();
    expect(reset.state).toEqual(initial.state);
    expect(reset.runId).toBe(initial.runId + 1);
    expect(reset.rate).toBe(1);
    expect(reset.paused).toBe(true);
  });

  it.each([
    null,
    'PAUSE',
    {},
    { kind: 'STEP', ticks: -1 },
    { kind: 'STEP', ticks: 500 },
    { kind: 'SET_RATE', rate: 3 },
    { kind: 'SET_RATE', rate: '10' },
    { kind: 'FLY' },
  ])('rejects invalid command %j without mutation', (command) => {
    const session = new DebugSimulationSession();
    const before = session.snapshot().state;
    expect(session.handle(command).kind).toBe('ERROR');
    expect(session.snapshot().state).toEqual(before);
  });

  it('rejects stepping while running and ignores elapsed time while paused', () => {
    const session = new DebugSimulationSession();
    session.handle({ kind: 'RESUME' });
    expect(session.pump(100).state.tick).toBe(1);
    expect(session.handle({ kind: 'STEP', ticks: 10 }).kind).toBe('ERROR');
    session.handle({ kind: 'PAUSE' });
    expect(session.pump(100).state.tick).toBe(1);
  });

  it.each([1, 2, 5, 10])(
    'matches the headless engine at %sx and freezes at the demo boundary',
    (rate) => {
      const engine = new SimulationEngine(createSyntheticSurfaceConfig());
      engine.scheduleTaxiClearance(10, 'SIM101', 2000);
      engine.scheduleTaxiClearance(10, 'SIM202', 2000);
      engine.stepTicks(600);
      const session = new DebugSimulationSession();
      session.handle({ kind: 'SET_RATE', rate });
      session.handle({ kind: 'RESUME' });
      for (let i = 0; i < 600 / rate; i++) session.pump(100);
      expect(session.snapshot().state).toEqual(engine.getState());
      expect(session.snapshot().completed).toBe(true);
      expect(session.snapshot().paused).toBe(true);
      session.handle({ kind: 'RESUME' });
      expect(session.pump(1000).state.tick).toBe(600);
    },
  );

  it('replays identical state after reset and applies bounded wall-time backpressure', () => {
    const session = new DebugSimulationSession();
    session.handle({ kind: 'SET_RATE', rate: 10 });
    session.handle({ kind: 'RESUME' });
    expect(session.pump(10000).state.tick).toBe(25);
    for (let i = 0; i < 23; i++) session.pump(250);
    const first = session.snapshot().state;
    session.handle({ kind: 'RESET' });
    for (let i = 0; i < 60; i++) session.handle({ kind: 'STEP', ticks: 10 });
    expect(session.snapshot().state).toEqual(first);
    expect(session.snapshot().paused).toBe(true);
    expect(() => session.pump(NaN)).toThrow();
  });

  it('keeps snapshot mutation outside authoritative state', () => {
    const session = new DebugSimulationSession();
    session.snapshot().state.aircraft.SIM101!.pose.position.eastM = 999;
    expect(session.snapshot().state.aircraft.SIM101!.pose.position.eastM).toBe(
      -80,
    );
  });
});

describe('renderer coordinate frame', () => {
  it('maps north to -Z, east to +X, and up to +Y', () => {
    expect(toScene({ eastM: 10, northM: 20, upM: 5 })).toEqual([10, 5, -20]);
    // A model whose nose is local -Z points east after clockwise heading rotation.
    const yaw = toSceneHeading(Math.PI / 2);
    expect(-Math.sin(yaw)).toBeCloseTo(1);
    expect(-Math.cos(yaw)).toBeCloseTo(0);
  });
});
