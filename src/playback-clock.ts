/**
 * Decides which server tick to draw on each frame.
 *
 * The server sends snapshots at a steady rate, but they arrive unevenly. The
 * clock draws remote bodies a little in the past, so there is usually a
 * snapshot on both sides of the drawn tick to interpolate between.
 *
 * The drawn tick advances with real time. It only steers toward its ideal
 * position, slightly faster or slower, instead of being recomputed from the
 * newest snapshot every frame. That keeps network jitter off the screen.
 */

export interface PlaybackClockOptions {
  /** Server simulation ticks per second. */
  readonly tickRate: number;
  /** Time between snapshots. */
  readonly snapshotIntervalMs: number;
  /** Interpolation delay on a clean connection. */
  readonly baseDelayMs: number;
  /** The delay never grows past this, however bad the connection is. */
  readonly maximumDelayMs: number;
}

/** Up to this error (in ticks), playback runs at most 6% off real time. */
const GENTLE_ERROR_TICKS = 6;
export const GENTLE_RATE_ADJUSTMENT = 0.06;
/** From this error on, it may run up to 30% off: a short catch-up after a stall. */
const FAST_ERROR_TICKS = 30;
export const FAST_RATE_ADJUSTMENT = 0.3;
/** Beyond this error, steering would take too long, so playback jumps. */
export const SNAP_TICKS = 60;
const STEER_TIME_CONSTANT_MS = 250;

/** How slowly the delay relaxes after a late snapshot. */
const LATENESS_DECAY_TIME_CONSTANT_MS = 4_000;
/** Safety margin on top of the lateness seen so far. */
const LATENESS_MARGIN_MS = 12;

/**
 * The clock offset is the lowest one seen, but it may creep up by 200 ppm.
 * Without this, a client clock running fast would leave the estimate ahead
 * of the server for good.
 */
const CLOCK_OFFSET_RELAX_PER_MS = 0.0002;

/** A longer gap between frames is a stalled page, so playback jumps. */
const MAXIMUM_FRAME_MS = 250;
/** With no frame for this long, late snapshots are the page's fault, not the network's. */
const STALLED_PAGE_MS = 100;

export class PlaybackClock {
  readonly #options: PlaybackClockOptions;
  #snapshotIntervalMs: number;
  #latestTick = 0;
  #latestServerTimeMs = 0;
  #clockOffsetMs = Number.POSITIVE_INFINITY;
  #clockOffsetAtMs = 0;
  #latenessMs = 0;
  #latenessAtMs = 0;
  #targetDelayMs: number;
  #playbackTick: number | undefined;
  #lastFrameMs: number | undefined;
  #rate = 1;

  public constructor(options: PlaybackClockOptions) {
    this.#options = options;
    this.#snapshotIntervalMs = options.snapshotIntervalMs;
    this.#targetDelayMs = options.baseDelayMs;
  }

  /** The newest snapshot's tick. */
  public get latestTick(): number {
    return this.#latestTick;
  }

  /** The interpolation delay that playback is steering toward. */
  public get targetDelayMs(): number {
    return this.#targetDelayMs;
  }

  /** The tick drawn in the current frame. Updated by `advance`. */
  public get playbackTick(): number {
    return this.#playbackTick ?? this.#latestTick;
  }

  /** Playback speed for replays: 2 plays twice as fast. Live games leave it at 1. */
  public setRate(rate: number): void {
    if (rate > 0 && Number.isFinite(rate)) this.#rate = rate;
  }

  public setSnapshotInterval(intervalMs: number): void {
    if (intervalMs > 0 && Number.isFinite(intervalMs)) this.#snapshotIntervalMs = intervalMs;
  }

  public reset(): void {
    this.#latestTick = 0;
    this.#latestServerTimeMs = 0;
    this.#clockOffsetMs = Number.POSITIVE_INFINITY;
    this.#clockOffsetAtMs = 0;
    this.#latenessMs = 0;
    this.#latenessAtMs = 0;
    this.#targetDelayMs = this.#options.baseDelayMs;
    this.#playbackTick = undefined;
    this.#lastFrameMs = undefined;
  }

  /**
   * Call for every snapshot, in order.
   *
   * `receivedAtMs` is `performance.now()` when the message is handled. Don't
   * pass the last frame's time: after a hidden tab it is seconds old, which
   * would corrupt the clock offset.
   */
  public snapshot(receivedAtMs: number, tick: number, serverTimeMs: number): void {
    this.#latestTick = tick;
    this.#latestServerTimeMs = serverTimeMs;

    // The fastest snapshot so far is the best estimate of the clock offset.
    const offsetMs = receivedAtMs - serverTimeMs;
    const relaxedOffsetMs =
      this.#clockOffsetMs +
      Math.max(0, receivedAtMs - this.#clockOffsetAtMs) * CLOCK_OFFSET_RELAX_PER_MS;
    this.#clockOffsetMs = Math.min(relaxedOffsetMs, offsetMs);
    this.#clockOffsetAtMs = receivedAtMs;

    // Snapshots that waited while the page was stalled say nothing about the
    // network, so they must not raise the delay.
    const lastFrameMs = this.#lastFrameMs;
    if (lastFrameMs !== undefined && receivedAtMs - lastFrameMs > STALLED_PAGE_MS) return;

    // Remember the worst recent lateness and let it fade slowly.
    const latenessMs = Math.max(0, offsetMs - this.#clockOffsetMs);
    const decayedMs =
      this.#latenessMs *
      Math.exp(-Math.max(0, receivedAtMs - this.#latenessAtMs) / LATENESS_DECAY_TIME_CONSTANT_MS);
    this.#latenessMs = Math.max(latenessMs, decayedMs);
    this.#latenessAtMs = receivedAtMs;

    const neededDelayMs = this.#latenessMs + this.#snapshotIntervalMs + LATENESS_MARGIN_MS;
    this.#targetDelayMs = Math.min(
      this.#options.maximumDelayMs,
      Math.max(this.#options.baseDelayMs, neededDelayMs),
    );
  }

  /** The server's tick right now, continuous between snapshots. Good for timers. */
  public estimatedServerTick(timeMs: number): number {
    if (!Number.isFinite(this.#clockOffsetMs)) return this.#latestTick;
    const serverTimeMs = timeMs - this.#clockOffsetMs;
    const sinceLatestMs = Math.max(0, serverTimeMs - this.#latestServerTimeMs);
    return this.#latestTick + (sinceLatestMs / 1_000) * this.#ticksPerSecond();
  }

  /** Call once per drawn frame. Returns the tick to draw remote bodies at. */
  public advance(timeMs: number): number {
    const ideal =
      this.estimatedServerTick(timeMs) - (this.#targetDelayMs / 1_000) * this.#ticksPerSecond();
    const lastFrameMs = this.#lastFrameMs;
    this.#lastFrameMs = timeMs;
    const current = this.#playbackTick;
    const elapsedMs = lastFrameMs === undefined ? 0 : timeMs - lastFrameMs;

    if (
      current === undefined ||
      !Number.isFinite(this.#clockOffsetMs) ||
      elapsedMs > MAXIMUM_FRAME_MS ||
      Math.abs(ideal - current) > SNAP_TICKS * this.#rate
    ) {
      this.#playbackTick = Math.min(ideal, this.#latestTick);
      return this.#playbackTick;
    }
    if (elapsedMs <= 0) return current;

    const step = (elapsedMs / 1_000) * this.#ticksPerSecond();
    const error = ideal - (current + step);
    const steer = error * (1 - Math.exp(-elapsedMs / STEER_TIME_CONSTANT_MS));

    // Small errors are corrected too gently to notice, large ones faster.
    const urgency = clamp(
      (Math.abs(error) - GENTLE_ERROR_TICKS * this.#rate) /
        ((FAST_ERROR_TICKS - GENTLE_ERROR_TICKS) * this.#rate),
      0,
      1,
    );
    const maximumSteer =
      step *
      (GENTLE_RATE_ADJUSTMENT + (FAST_RATE_ADJUSTMENT - GENTLE_RATE_ADJUSTMENT) * urgency);

    // Never backwards, and never past the newest snapshot: nothing is guessed.
    const next = current + step + clamp(steer, -maximumSteer, maximumSteer);
    this.#playbackTick = Math.max(current, Math.min(this.#latestTick, next));
    return this.#playbackTick;
  }

  #ticksPerSecond(): number {
    return this.#options.tickRate * this.#rate;
  }
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}
