/** Blends two values; `amount` runs from 0 (`from`) to 1 (`to`). */
export type Interpolate<T> = (from: T, to: T, amount: number) => T;

interface Sample<T> {
  readonly tick: number;
  readonly value: T;
}

/**
 * The recent snapshots of one remote body. `sample` returns its state at any
 * tick between them, and holds the first or last one outside that range.
 */
export class SnapshotBuffer<T> {
  readonly #samples: Sample<T>[] = [];
  readonly #interpolate: Interpolate<T>;
  readonly #capacity: number;

  public constructor(interpolate: Interpolate<T>, capacity = 60) {
    this.#interpolate = interpolate;
    this.#capacity = capacity;
  }

  /** Adds a snapshot. One that isn't newer than the last is ignored. */
  public push(tick: number, value: T): void {
    const latest = this.#samples.at(-1);
    if (latest !== undefined && tick <= latest.tick) return;
    this.#samples.push({ tick, value });
    if (this.#samples.length > this.#capacity) this.#samples.shift();
  }

  public sample(tick: number): T | undefined {
    // Playback sits close behind the newest sample, so search from that end.
    for (let index = this.#samples.length - 1; index >= 0; index -= 1) {
      const from = this.#samples[index];
      if (from === undefined || from.tick > tick) continue;
      const to = this.#samples[index + 1];
      if (to === undefined) return from.value;
      return this.#interpolate(from.value, to.value, (tick - from.tick) / (to.tick - from.tick));
    }
    return this.#samples[0]?.value;
  }

  public clear(): void {
    this.#samples.length = 0;
  }
}

export interface Vector2 {
  readonly x: number;
  readonly y: number;
}

export function interpolateVector(from: Vector2, to: Vector2, amount: number): Vector2 {
  return { x: from.x + (to.x - from.x) * amount, y: from.y + (to.y - from.y) * amount };
}

/** Takes the short way round, so turning from 350° to 10° doesn't spin backwards. */
export function interpolateAngle(from: number, to: number, amount: number): number {
  const difference = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  return from + difference * amount;
}
