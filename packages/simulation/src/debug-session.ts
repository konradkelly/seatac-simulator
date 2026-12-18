import { SimulationEngine } from './engine.js';
import { getDebugScenario } from './debug-scenarios.js';
import { getFlights } from './flights.js';
import { scheduleRunwayCrossingDemo } from './synthetic-runway.js';
import type { SimulationRate } from './clock.js';
import { parseSimulationCommand } from '../../shared/src/simulation-protocol.js';
import type {
  DebugScenarioId,
  DebugSnapshot,
  SimulationResponse,
} from '../../shared/src/simulation-protocol.js';

/** Browser-independent owner of the synthetic debug run. Worker supplies wall time only. */
export class DebugSimulationSession {
  private scenario: ReturnType<typeof getDebugScenario>;
  private engine: SimulationEngine;
  private rate: SimulationRate = 1;
  private revision = 0;
  private runId = 0;
  private crossingSequence = 0;

  constructor(scenarioId: DebugScenarioId = 'SYNTHETIC-TAXI-01') {
    this.scenario = getDebugScenario(scenarioId);
    this.engine = this.createEngine();
  }
  get durationTicks(): number {
    return this.scenario.durationTicks;
  }

  snapshot(): DebugSnapshot {
    return {
      state: this.engine.getState(),
      paused: this.engine.paused,
      rate: this.rate,
      completed: this.engine.tick >= this.durationTicks,
      revision: this.revision++,
      runId: this.runId,
      tickSeconds: 0.1,
      durationTicks: this.durationTicks,
      crossingRequests: this.engine.getCrossingRequests(),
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
          this.crossingSequence = 0;
          break;
        case 'LOAD_SCENARIO': {
          const scenario = getDebugScenario(command.scenarioId);
          const next = this.createEngine(scenario);
          this.scenario = scenario;
          this.engine = next;
          this.rate = 1;
          this.runId++;
          this.crossingSequence = 0;
          break;
        }
        case 'SET_RATE':
          this.rate = command.rate;
          this.engine.setRate(command.rate);
          break;
        case 'REQUEST_CROSSING': {
          if (
            this.scenario.config.scenarioId !== 'SYNTHETIC-MANUAL-CROSSING-01'
          )
            throw new Error(
              'Choose the Manual crossing request scenario to send requests',
            );
          const state = this.engine.getState();
          const aircraft = Object.hasOwn(state.aircraft, command.aircraftId)
            ? state.aircraft[command.aircraftId]
            : undefined;
          const journey = this.scenario.config.surface!.journeys.find(
            (item) => item.aircraftId === command.aircraftId,
          );
          const crossing = this.scenario.config.runways!.crossings.find(
            (item) => item.id === journey?.crossingId,
          );
          if (
            !aircraft ||
            !crossing ||
            aircraft.phase !== 'HOLD_SHORT' ||
            aircraft.groundSpeedMps !== 0 ||
            this.engine.tick >= this.durationTicks ||
            Object.values(state.clearances).some(
              (item) =>
                item.aircraftId === aircraft.id &&
                item.action === 'RUNWAY_CROSS' &&
                (item.status === 'ACTIVE' || item.status === 'COMPLETED'),
            )
          )
            throw new Error(
              'Aircraft is not eligible for a new crossing request',
            );
          if (
            this.engine
              .getCrossingRequests()
              .some((request) => request.aircraftId === aircraft.id)
          )
            throw new Error('A crossing request is already queued');
          const duration = this.engine.getTaxiDurationTicks(aircraft.id);
          if (
            duration === undefined ||
            this.engine.tick + 1 + duration > this.durationTicks
          )
            throw new Error(
              'Not enough simulation time remains to finish this crossing. Reset the run.',
            );
          this.engine.scheduleRunwayCrossing(this.engine.tick + 1, {
            id: `interactive-crossing-${this.crossingSequence}`,
            aircraftId: aircraft.id,
            physicalRunwayId: crossing.physicalRunwayId,
            entryNodeId: crossing.entryNodeId,
            validForTicks: 600,
          });
          this.crossingSequence++;
          break;
        }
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

  private createEngine(scenario = this.scenario): SimulationEngine {
    const engine = new SimulationEngine(scenario.config);
    if (getFlights(scenario.config).length) return engine;
    if (scenario.config.runways)
      scheduleRunwayCrossingDemo(
        engine,
        scenario.config.scenarioId !== 'SYNTHETIC-MANUAL-CROSSING-01',
      );
    else
      for (const journey of scenario.config.surface!.journeys)
        engine.scheduleTaxiClearance(10, journey.aircraftId, 2000);
    return engine;
  }
}
