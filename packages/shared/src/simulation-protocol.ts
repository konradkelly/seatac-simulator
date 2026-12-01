import type { WorldState } from '../../../src/contracts.js';
import type { SimulationRate } from '../../simulation/src/clock.js';
import type { CrossingRequestSnapshot } from '../../simulation/src/runway.js';

export type DebugScenarioId =
  | 'SYNTHETIC-TAXI-01'
  | 'SYNTHETIC-CURVED-TAXI-01'
  | 'SYNTHETIC-RUNWAY-CROSSING-01'
  | 'SYNTHETIC-MANUAL-CROSSING-01'
  | 'SYNTHETIC-ARRIVAL-01'
  | 'SYNTHETIC-ARRIVAL-STAND-01'
  | 'SYNTHETIC-TURNAROUND-01'
  | 'SYNTHETIC-TAXI-OUT-01'
  | 'SYNTHETIC-DEPARTURE-01';

export type SimulationCommand =
  | { kind: 'PAUSE' | 'RESUME' | 'RESET' }
  | { kind: 'STEP'; ticks: 1 | 10 }
  | { kind: 'SET_RATE'; rate: SimulationRate }
  | { kind: 'LOAD_SCENARIO'; scenarioId: DebugScenarioId }
  | { kind: 'REQUEST_CROSSING'; aircraftId: string };

export interface DebugSnapshot {
  state: WorldState;
  paused: boolean;
  rate: SimulationRate;
  completed: boolean;
  revision: number;
  runId: number;
  tickSeconds: 0.1;
  durationTicks: number;
  crossingRequests: readonly CrossingRequestSnapshot[];
}

export type SimulationResponse =
  | { kind: 'SNAPSHOT'; snapshot: DebugSnapshot }
  | { kind: 'ERROR'; message: string };

/** Reject malformed UI/worker inputs before touching authoritative state. */
export function parseSimulationCommand(value: unknown): SimulationCommand {
  if (!value || typeof value !== 'object')
    throw new Error('Expected a simulation command');
  const command = value as Record<string, unknown>;
  if (
    command.kind === 'LOAD_SCENARIO' &&
    (command.scenarioId === 'SYNTHETIC-TAXI-01' ||
      command.scenarioId === 'SYNTHETIC-CURVED-TAXI-01' ||
      command.scenarioId === 'SYNTHETIC-RUNWAY-CROSSING-01' ||
      command.scenarioId === 'SYNTHETIC-MANUAL-CROSSING-01' ||
      command.scenarioId === 'SYNTHETIC-ARRIVAL-01' ||
      command.scenarioId === 'SYNTHETIC-ARRIVAL-STAND-01' ||
      command.scenarioId === 'SYNTHETIC-TURNAROUND-01' ||
      command.scenarioId === 'SYNTHETIC-TAXI-OUT-01' ||
      command.scenarioId === 'SYNTHETIC-DEPARTURE-01')
  )
    return { kind: 'LOAD_SCENARIO', scenarioId: command.scenarioId };
  if (
    command.kind === 'REQUEST_CROSSING' &&
    typeof command.aircraftId === 'string' &&
    command.aircraftId.length > 0
  )
    return { kind: 'REQUEST_CROSSING', aircraftId: command.aircraftId };
  if (
    command.kind === 'PAUSE' ||
    command.kind === 'RESUME' ||
    command.kind === 'RESET'
  )
    return { kind: command.kind };
  if (command.kind === 'STEP' && (command.ticks === 1 || command.ticks === 10))
    return { kind: 'STEP', ticks: command.ticks };
  if (
    command.kind === 'SET_RATE' &&
    (command.rate === 1 ||
      command.rate === 2 ||
      command.rate === 5 ||
      command.rate === 10)
  )
    return { kind: 'SET_RATE', rate: command.rate };
  throw new Error('Unsupported simulation command or value');
}
