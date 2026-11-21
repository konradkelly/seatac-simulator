export type SimulationRate = 1 | 2 | 5 | 10;

export function assertTickCount(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError('Tick count must be a nonnegative safe integer');
  }
}

/** Wall time only determines how many 100 ms steps to execute. Never stretches dt. */
export class SimulationClock {
  readonly tickSeconds = 0.1;
  private currentTick = 0;
  private remainderMs = 0;
  private running = false;
  private multiplier: SimulationRate = 1;

  get tick(): number {
    return this.currentTick;
  }
  get paused(): boolean {
    return !this.running;
  }
  get rate(): SimulationRate {
    return this.multiplier;
  }

  pause(): void {
    this.running = false;
  }
  resume(): void {
    this.running = true;
  }

  setRate(rate: SimulationRate): void {
    if (![1, 2, 5, 10].includes(rate)) throw new RangeError('Unsupported rate');
    this.multiplier = rate;
  }

  step(ticks: number): void {
    assertTickCount(ticks);
    assertTickCount(this.currentTick + ticks);
    this.currentTick += ticks;
  }

  advanceWallTime(elapsedMs: number): number {
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0) {
      throw new RangeError(
        'Elapsed milliseconds must be finite and nonnegative',
      );
    }
    if (!this.running) return 0;
    const total = this.remainderMs + elapsedMs * this.multiplier;
    // Absorb sub-nanosecond floating-point drift at a tick boundary.
    const ticks = Math.floor((total + 1e-9) / 100);
    this.step(ticks);
    this.remainderMs = Math.max(0, total - ticks * 100);
    return ticks;
  }
}
