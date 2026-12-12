/** The server's tick rate in this demo. */
export const TICK_RATE = 60;
const TICK_MS = 1_000 / TICK_RATE;

const LATENCY_MS = 40;
/** Over TCP a lost packet is sent again, and everything behind it waits. */
const RETRANSMIT_MS = 200;
/** The server's clock doesn't match the browser's. */
const SERVER_CLOCK_AHEAD_MS = 12_345;

export interface Snapshot {
  readonly tick: number;
  readonly serverTimeMs: number;
  readonly arrivesAtMs: number;
}

/** A server sending ordered snapshots over an unreliable connection. */
export class SimulatedNetwork {
  public jitterMs = 0;
  public lossRate = 0;
  public snapshotsPerSecond = 20;
  readonly #startMs: number;
  readonly #inFlight: Snapshot[] = [];
  #nextTick = 0;
  #lastArrivalMs = 0;
  #blockedUntilMs = 0;

  public constructor(startMs: number) {
    this.#startMs = startMs;
  }

  /** The true server tick, which a real client never knows. */
  public serverTick(nowMs: number): number {
    return (nowMs - this.#startMs) / TICK_MS;
  }

  public lagSpike(nowMs: number, durationMs: number): void {
    this.#blockedUntilMs = nowMs + durationMs;
  }

  /** Every snapshot that has arrived by now, oldest first. */
  public receive(nowMs: number): Snapshot[] {
    this.#send(nowMs);
    const firstPending = this.#inFlight.findIndex((snapshot) => snapshot.arrivesAtMs > nowMs);
    return this.#inFlight.splice(0, firstPending === -1 ? this.#inFlight.length : firstPending);
  }

  #send(nowMs: number): void {
    while (this.#nextTick <= this.serverTick(nowMs)) {
      const sentAtMs = this.#startMs + this.#nextTick * TICK_MS;
      const retransmitMs = Math.random() < this.lossRate ? RETRANSMIT_MS : 0;
      const arrivesAtMs = Math.max(
        sentAtMs + LATENCY_MS + Math.random() * this.jitterMs + retransmitMs,
        this.#lastArrivalMs,
        this.#blockedUntilMs,
      );
      this.#lastArrivalMs = arrivesAtMs;
      this.#inFlight.push({
        tick: this.#nextTick,
        serverTimeMs: sentAtMs + SERVER_CLOCK_AHEAD_MS,
        arrivesAtMs,
      });
      this.#nextTick += TICK_RATE / this.snapshotsPerSecond;
    }
  }
}
