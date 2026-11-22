import type { WorldState } from '../../../src/contracts.js';
import type { SimulationRate } from '../../simulation/src/clock.js';

export type SimulationCommand =
  | { kind: 'PAUSE' | 'RESUME' | 'RESET' }
  | { kind: 'STEP'; ticks: 1 | 10 }
  | { kind: 'SET_RATE'; rate: SimulationRate };

export interface DebugSnapshot {
  state: WorldState;
  paused: boolean;
  rate: SimulationRate;
  completed: boolean;
  revision: number;
  runId: number;
  tickSeconds: 0.1;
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
