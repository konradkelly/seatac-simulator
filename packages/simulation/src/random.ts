/** Mulberry32. Explicit uint32 state supports deterministic continuation, including seed 0. */
export class SeededRandom {
  private value: number;

  constructor(seed: number) {
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
      throw new RangeError('Seed must be an unsigned 32-bit integer');
    }
    this.value = seed;
  }

  get state(): number {
    return this.value;
  }

  next(): number {
    this.value = (this.value + 0x6d2b79f5) >>> 0;
    let result = this.value;
    result = Math.imul(result ^ (result >>> 15), result | 1);
    result ^= result + Math.imul(result ^ (result >>> 7), result | 61);
    return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
  }
}
