import { SimulationEngine } from './engine.js';
import { createSyntheticSurfaceConfig } from './synthetic-surface.js';
import type { SimulationRate } from './clock.js';
import { parseSimulationCommand } from '../../shared/src/simulation-protocol.js';
import type {
  DebugSnapshot,
  SimulationResponse,
} from '../../shared/src/simulation-protocol.js';

/** Browser-independent owner of the synthetic debug run. Worker supplies wall time only. */
export class DebugSimulationSession {
  private engine = this.createEngine();
  private rate: SimulationRate = 1;
  private revision = 0;
  private runId = 0;
  readonly durationTicks = 600;

  snapshot(): DebugSnapshot {
    return {
      state: this.engine.getState(),
      paused: this.engine.paused,
      rate: this.rate,
      completed: this.engine.tick >= this.durationTicks,
      revision: this.revision++,
      runId: this.runId,
      tickSeconds: 0.1,
    };
  }

  handle(input: unknown): SimulationResponse {
    try {
      const command = parseSimulationCommand(input);
      switch (command.kind) {
        case 'PAUSE':
          this.engine.pause();
          break;
        case 'RESUME':
          if (this.engine.tick < this.durationTicks) this.engine.resume();
          break;
        case 'RESET':
          this.engine = this.createEngine();
          this.rate = 1;
          this.runId++;
          break;
        case 'SET_RATE':
          this.rate = command.rate;
          this.engine.setRate(command.rate);
          break;
        case 'STEP':
          if (!this.engine.paused) throw new Error('Pause before stepping');
          this.engine.stepTicks(
            Math.min(command.ticks, this.durationTicks - this.engine.tick),
          );
          break;
      }
      return { kind: 'SNAPSHOT', snapshot: this.snapshot() };
    } catch (error) {
      return {
        kind: 'ERROR',
        message:
          error instanceof Error ? error.message : 'Simulation command failed',
      };
    }
  }

  pump(elapsedMs: number): DebugSnapshot {
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0)
      throw new RangeError('Invalid worker elapsed time');
    // Backpressure slows wall-clock progress after a stalled tab, never enlarges or skips a sim tick.
    const remainingMs =
      ((this.durationTicks - this.engine.tick) * 100) / this.rate;
    this.engine.advanceWallTime(Math.min(elapsedMs, 250, remainingMs));
    if (this.engine.tick >= this.durationTicks) this.engine.pause();
    return this.snapshot();
  }

  private createEngine(): SimulationEngine {
    const engine = new SimulationEngine(createSyntheticSurfaceConfig());
    engine.scheduleTaxiClearance(10, 'SIM101', 2000);
    engine.scheduleTaxiClearance(10, 'SIM202', 2000);
    return engine;
  }
}
