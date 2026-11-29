import { describe, expect, it } from 'vitest';
import { DebugSimulationSession } from '../packages/simulation/src/debug-session.js';

function manual() {
  const session = new DebugSimulationSession();
  expect(
    session.handle({
      kind: 'LOAD_SCENARIO',
      scenarioId: 'SYNTHETIC-MANUAL-CROSSING-01',
    }).kind,
  ).toBe('SNAPSHOT');
  return session;
}
function step(session: DebugSimulationSession, ticks: number) {
  for (let index = 0; index < ticks / 10; index++)
    session.handle({ kind: 'STEP', ticks: 10 });
}

describe('interactive crossing requests', () => {
  it('never moves without a user request even after the runway becomes free', () => {
    const session = manual();
    step(session, 600);
    expect(session.snapshot().state.aircraft.SIM101!.pose.position.eastM).toBe(
      -60,
    );
    expect(session.snapshot().state.aircraft.SIM101!.waitReason).toBe(
      'RUNWAY_CROSSING',
    );
    expect(session.snapshot().crossingRequests).toEqual([]);
    expect(
      session
        .snapshot()
        .state.events.some((event) => event.type === 'RUNWAY_ENTRY'),
    ).toBe(false);
  });

  it('queues while paused, reports scope, and rejects repeated clicks before the next tick', () => {
    const session = manual();
    const before = session.snapshot().state;
    expect(
      session.handle({ kind: 'REQUEST_CROSSING', aircraftId: 'SIM101' }).kind,
    ).toBe('SNAPSHOT');
    const queued = session.snapshot();
    expect(queued.state).toEqual(before);
    expect(queued.paused).toBe(true);
    expect(queued.crossingRequests).toEqual([
      {
        id: 'interactive-crossing-0',
        aircraftId: 'SIM101',
        physicalRunwayId: 'DEMO-RWY',
        entryNodeId: 'CROSS-ENTRY',
        requestedTick: 1,
        expiresTick: 601,
        status: 'SCHEDULED',
      },
    ]);
    expect(
      session.handle({ kind: 'REQUEST_CROSSING', aircraftId: 'SIM101' }).kind,
    ).toBe('ERROR');
    expect(session.snapshot().crossingRequests).toEqual(
      queued.crossingRequests,
    );
    session.handle({ kind: 'STEP', ticks: 1 });
    expect(session.snapshot().crossingRequests[0]!.status).toBe('PENDING');
  });

  it('holds a queued request until release and completes the crossing with scoped authority', () => {
    const session = manual();
    session.handle({ kind: 'REQUEST_CROSSING', aircraftId: 'SIM101' });
    step(session, 190);
    expect(session.snapshot().state.aircraft.SIM101!.groundSpeedMps).toBe(0);
    expect(session.snapshot().crossingRequests).toHaveLength(1);
    step(session, 10);
    expect(session.snapshot().crossingRequests).toEqual([]);
    expect(
      Object.values(session.snapshot().state.clearances).find(
        (item) => item.action === 'RUNWAY_CROSS',
      ),
    ).toMatchObject({
      issuedTick: 200,
      resourceId: 'DEMO-RWY',
      locationNodeId: 'CROSS-ENTRY',
    });
    expect(
      session.handle({ kind: 'REQUEST_CROSSING', aircraftId: 'SIM101' }).kind,
    ).toBe('ERROR');
    step(session, 300);
    expect(session.snapshot().state.aircraft.SIM101!.pose.position.eastM).toBe(
      60,
    );
    expect(
      session.handle({ kind: 'REQUEST_CROSSING', aircraftId: 'SIM101' }).kind,
    ).toBe('ERROR');
  });

  it('can request after the runway is free without granting permission inside the UI command', () => {
    const session = manual();
    step(session, 300);
    session.handle({ kind: 'REQUEST_CROSSING', aircraftId: 'SIM101' });
    expect(session.snapshot().state.aircraft.SIM101!.phase).toBe('HOLD_SHORT');
    session.handle({ kind: 'STEP', ticks: 1 });
    expect(session.snapshot().state.aircraft.SIM101!.phase).toBe('TAXI_OUT');
  });

  it.each([
    { kind: 'REQUEST_CROSSING' },
    { kind: 'REQUEST_CROSSING', aircraftId: 1 },
    { kind: 'REQUEST_CROSSING', aircraftId: '' },
    { kind: 'REQUEST_CROSSING', aircraftId: 'missing' },
  ])(
    'rejects invalid input %j without changing state or the queue',
    (command) => {
      const session = manual();
      const before = session.snapshot();
      expect(session.handle(command).kind).toBe('ERROR');
      expect(session.snapshot().state).toEqual(before.state);
      expect(session.snapshot().crossingRequests).toEqual([]);
    },
  );

  it('rejects requests in the scripted cases and near the end of a manual run', () => {
    const session = new DebugSimulationSession();
    expect(
      session.handle({ kind: 'REQUEST_CROSSING', aircraftId: 'SIM101' }).kind,
    ).toBe('ERROR');
    session.handle({
      kind: 'LOAD_SCENARIO',
      scenarioId: 'SYNTHETIC-RUNWAY-CROSSING-01',
    });
    expect(
      session.handle({ kind: 'REQUEST_CROSSING', aircraftId: 'SIM101' }).kind,
    ).toBe('ERROR');
    const late = manual();
    step(late, 1000);
    expect(
      late.handle({ kind: 'REQUEST_CROSSING', aircraftId: 'SIM101' }),
    ).toMatchObject({
      kind: 'ERROR',
      message: expect.stringContaining('Not enough simulation time'),
    });
    expect(late.snapshot().crossingRequests).toEqual([]);
  });

  it('clears queued commands and restarts deterministic request IDs on reset', () => {
    const session = manual();
    session.handle({ kind: 'REQUEST_CROSSING', aircraftId: 'SIM101' });
    const request = session.snapshot().crossingRequests;
    session.handle({ kind: 'RESET' });
    expect(session.snapshot().crossingRequests).toEqual([]);
    expect(session.snapshot().state.scenarioId).toBe(
      'SYNTHETIC-MANUAL-CROSSING-01',
    );
    session.handle({ kind: 'REQUEST_CROSSING', aircraftId: 'SIM101' });
    expect(session.snapshot().crossingRequests).toEqual(request);
    const detached = session.snapshot();
    detached.crossingRequests[0]!.entryNodeId = 'wrong';
    expect(session.snapshot().crossingRequests[0]!.entryNodeId).toBe(
      'CROSS-ENTRY',
    );
  });

  it.each([1, 2, 5, 10])(
    'replays the same tick-stamped command identically at %sx',
    (rate) => {
      const expected = manual();
      step(expected, 10);
      expected.handle({ kind: 'REQUEST_CROSSING', aircraftId: 'SIM101' });
      step(expected, 590);
      const actual = manual();
      step(actual, 10);
      actual.handle({ kind: 'REQUEST_CROSSING', aircraftId: 'SIM101' });
      actual.handle({ kind: 'SET_RATE', rate });
      actual.handle({ kind: 'RESUME' });
      for (let i = 0; i < 590 / rate; i++) actual.pump(100);
      expect(actual.snapshot().state).toEqual(expected.snapshot().state);
    },
  );
});
