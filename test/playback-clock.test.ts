import { describe, expect, it } from "vitest";

import {
  FAST_RATE_ADJUSTMENT,
  GENTLE_RATE_ADJUSTMENT,
  SNAP_TICKS,
  PlaybackClock,
} from "../src/playback-clock.js";

const HZ = 60;
const TICK_MS = 1_000 / HZ;
const LATENCY_MS = 40;

function clock(): PlaybackClock {
  return new PlaybackClock({
    tickRate: HZ,
    baseDelayMs: 100,
    maximumDelayMs: 180,
    snapshotIntervalMs: TICK_MS,
  });
}

/** A seeded unit generator (mulberry32) for repeatable jitter. */
function unit(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface Arrival {
  readonly atMs: number;
  readonly tick: number;
  readonly serverTimeMs: number;
}

/**
 * Snapshots of ticks 1..n: the server sends tick k a little after its ideal
 * time (its loop isn't perfectly even), and each arrives `latency(k)` later, in order.
 */
function arrivals(
  ticks: number,
  serverLatenessMs: (tick: number) => number,
  latency: (tick: number) => number,
): Arrival[] {
  const list: Arrival[] = [];
  let previous = 0;
  for (let tick = 1; tick <= ticks; tick += 1) {
    const serverTimeMs = 1_000 + tick * TICK_MS + serverLatenessMs(tick);
    previous = Math.max(previous, serverTimeMs + latency(tick));
    list.push({ atMs: previous, tick, serverTimeMs });
  }
  return list;
}

/**
 * A spell with no frames: a hidden tab (messages are still handled as they
 * arrive) or a long main-thread task (they wait in the queue until it ends).
 */
interface Stall {
  readonly fromMs: number;
  readonly toMs: number;
  readonly kind: "hidden" | "hitch";
}

interface Frame {
  readonly timeMs: number;
  readonly tick: number;
  /** The newest snapshot's tick when the frame was drawn. */
  readonly latest: number;
}

/**
 * Plays arrivals and frames; returns each frame's playback tick and time.
 * Messages are stamped when handled (`performance.now()`).
 */
function play(
  subject: PlaybackClock,
  list: readonly Arrival[],
  fps: number,
  untilMs: number,
  stalls: readonly Stall[] = [],
): Frame[] {
  const handledAt = (atMs: number): number => {
    const hitch = stalls.find(
      (stall) => stall.kind === "hitch" && atMs >= stall.fromMs && atMs < stall.toMs,
    );
    return hitch === undefined ? atMs : hitch.toMs;
  };
  const stalled = (timeMs: number): boolean =>
    stalls.some((stall) => timeMs >= stall.fromMs && timeMs < stall.toMs);
  const frames: Frame[] = [];
  let next = 0;
  const startMs = list[0]?.atMs ?? 0;
  for (let timeMs = startMs + 1_000 / fps; timeMs <= untilMs; timeMs += 1_000 / fps) {
    while (next < list.length) {
      const arrival = list[next];
      if (arrival === undefined || handledAt(arrival.atMs) > timeMs) break;
      subject.snapshot(handledAt(arrival.atMs), arrival.tick, arrival.serverTimeMs);
      next += 1;
    }
    if (stalled(timeMs)) continue;
    frames.push({ timeMs, tick: subject.advance(timeMs), latest: subject.latestTick });
  }
  return frames;
}

/** Playback ticks per real-time tick, frame by frame (after the first second). */
function rates(frames: readonly { timeMs: number; tick: number }[]): number[] {
  const out: number[] = [];
  for (let index = 1; index < frames.length; index += 1) {
    const a = frames[index - 1];
    const b = frames[index];
    if (a === undefined || b === undefined || b.timeMs - (frames[0]?.timeMs ?? 0) < 1_000) continue;
    out.push((b.tick - a.tick) / ((b.timeMs - a.timeMs) / TICK_MS));
  }
  return out;
}

describe("PlaybackClock with a 50 ms base delay", () => {
  const shortDelay = (): PlaybackClock =>
    new PlaybackClock({
      tickRate: HZ,
      baseDelayMs: 50,
      maximumDelayMs: 180,
      snapshotIntervalMs: TICK_MS,
    });

  /** Frames, after the first two seconds, drawn at the newest snapshot (frozen there). */
  function frozenShare(frames: readonly Frame[], fromMs: number): number {
    const judged = frames.filter((frame) => frame.timeMs > fromMs);
    return judged.filter((frame) => frame.tick >= frame.latest - 1e-9).length / judged.length;
  }

  it("keeps the base on a clean line and stays a buffer behind", () => {
    const random = unit(21);
    const list = arrivals(
      1_200,
      () => random() * 5,
      () => LATENCY_MS + random() * 2,
    );
    const subject = shortDelay();
    const frames = play(subject, list, 60, list.at(-1)?.atMs ?? 0);
    expect(subject.targetDelayMs).toBe(50);
    expect(frozenShare(frames, (list[0]?.atMs ?? 0) + 2_000)).toBe(0);
  });

  it("raises the delay by itself under ±30 ms jitter and 5% loss", () => {
    for (const lossRate of [0, 0.05]) {
      const random = unit(lossRate > 0 ? 33 : 31);
      const list = arrivals(
        1_800,
        () => random() * 5,
        () => Math.max(2, LATENCY_MS + (random() * 2 - 1) * 30) + (random() < lossRate ? 110 : 0),
      );
      const subject = shortDelay();
      const frames = play(subject, list, 60, list.at(-1)?.atMs ?? 0);
      // The lateness rule lifts the delay well over the base (and within the ceiling).
      expect(subject.targetDelayMs).toBeGreaterThan(lossRate > 0 ? 90 : 75);
      expect(subject.targetDelayMs).toBeLessThanOrEqual(180);
      // Once adapted, the playback rarely catches the newest snapshot.
      const share = frozenShare(frames, (list[0]?.atMs ?? 0) + 2_000);
      expect(share).toBeLessThan(lossRate > 0 ? 0.05 : 0.01);
    }
  });
});

describe("PlaybackClock", () => {
  it("plays at real-time speed through 5 ms of uneven server timing", () => {
    const random = unit(7);
    const list = arrivals(
      600,
      () => random() * 5,
      () => LATENCY_MS + random() * 2,
    );
    for (const fps of [60, 144]) {
      const subject = clock();
      const frames = play(subject, list, fps, list.at(-1)?.atMs ?? 0);
      const observed = rates(frames);
      expect(observed.length).toBeGreaterThan(100);
      for (const rate of observed) {
        expect(rate).toBeGreaterThanOrEqual(1 - GENTLE_RATE_ADJUSTMENT - 1e-9);
        expect(rate).toBeLessThanOrEqual(1 + GENTLE_RATE_ADJUSTMENT + 1e-9);
      }
      // Still a buffer behind the newest snapshot (the delay is measured
      // from the present, which runs a little ahead of the newest arrival).
      const last = frames.at(-1);
      expect(last).toBeDefined();
      if (last !== undefined) {
        const behindMs = (subject.latestTick - last.tick) * TICK_MS;
        expect(behindMs).toBeGreaterThan(50);
        expect(behindMs).toBeLessThan(130);
      }
    }
  });

  it("raises the delay for late snapshots without a slow-motion hitch", () => {
    const random = unit(11);
    // From tick 300 on, every tenth snapshot arrives 90 ms late (and holds up the next few).
    const list = arrivals(
      900,
      () => random() * 5,
      (tick) => LATENCY_MS + (tick > 300 && tick % 10 === 0 ? 90 : random() * 4),
    );
    const subject = clock();
    const frames = play(subject, list, 60, list.at(-1)?.atMs ?? 0);
    expect(subject.targetDelayMs).toBeGreaterThan(110);
    expect(subject.targetDelayMs).toBeLessThanOrEqual(180);
    // The very first late snapshot outruns the 100 ms buffer (a freeze of a
    // frame or two is unavoidable without guessing). Once the delay has
    // grown, playback must never dip into slow motion.
    const adaptedAtMs = list[400]?.atMs ?? Infinity;
    for (const rate of rates(frames.filter((frame) => frame.timeMs > adaptedAtMs))) {
      expect(rate).toBeGreaterThanOrEqual(1 - GENTLE_RATE_ADJUSTMENT - 1e-9);
      expect(rate).toBeLessThanOrEqual(1 + GENTLE_RATE_ADJUSTMENT + 1e-9);
    }
  });

  it("never runs past the newest snapshot: a stall freezes, then it eases back (no jump)", () => {
    const random = unit(3);
    // Ticks 400–430 are held up 260 ms (a retransmit), everything behind them waits.
    const list = arrivals(
      700,
      () => random() * 5,
      (tick) => LATENCY_MS + (tick >= 400 && tick <= 403 ? 260 : random() * 2),
    );
    const subject = clock();
    let next = 0;
    const startMs = list[0]?.atMs ?? 0;
    let previousTick: number | undefined;
    for (let timeMs = startMs + TICK_MS; timeMs <= (list.at(-1)?.atMs ?? 0); timeMs += TICK_MS) {
      while (next < list.length && (list[next]?.atMs ?? Infinity) <= timeMs) {
        const arrival = list[next];
        if (arrival !== undefined)
          subject.snapshot(arrival.atMs, arrival.tick, arrival.serverTimeMs);
        next += 1;
      }
      const tick = subject.advance(timeMs);
      // Never ahead of what has arrived, never backwards.
      expect(tick).toBeLessThanOrEqual(subject.latestTick);
      if (previousTick !== undefined) {
        expect(tick).toBeGreaterThanOrEqual(previousTick);
        expect(tick - previousTick).toBeLessThanOrEqual(1 + FAST_RATE_ADJUSTMENT + 1e-9);
      }
      previousTick = tick;
    }
  });

  /** After `fromMs`: never past the newest snapshot, back at real time and the base delay. */
  function expectSettled(
    subject: PlaybackClock,
    frames: readonly Frame[],
    fromMs: number,
  ): void {
    for (const frame of frames) expect(frame.tick).toBeLessThanOrEqual(frame.latest);
    const after = frames.filter((frame) => frame.timeMs > fromMs);
    expect(after.length).toBeGreaterThan(60);
    for (const rate of rates([frames[0] ?? { timeMs: 0, tick: 0, latest: 0 }, ...after]).slice(1)) {
      expect(rate).toBeGreaterThanOrEqual(1 - GENTLE_RATE_ADJUSTMENT - 1e-9);
      expect(rate).toBeLessThanOrEqual(1 + GENTLE_RATE_ADJUSTMENT + 1e-9);
    }
    expect(subject.targetDelayMs).toBe(100);
    for (const frame of after) {
      const behindMs = (frame.latest - frame.tick) * TICK_MS;
      expect(behindMs).toBeGreaterThan(50);
      expect(behindMs).toBeLessThan(130);
    }
  }

  it("recovers at once from a 5 s hidden tab (snapshots kept arriving, no frames)", () => {
    const random = unit(5);
    const list = arrivals(
      900,
      () => random() * 5,
      () => LATENCY_MS + random() * 3,
    );
    const start = list[0]?.atMs ?? 0;
    const hidden: Stall = { fromMs: start + 3_000, toMs: start + 8_000, kind: "hidden" };
    const subject = clock();
    const frames = play(subject, list, 60, list.at(-1)?.atMs ?? 0, [hidden]);
    // Within half a second of the tab showing again, everything is normal.
    expectSettled(subject, frames, hidden.toMs + 500);
  });

  it("does not raise the delay after a 150 ms main-thread hitch, nor run past the newest snapshot", () => {
    const random = unit(9);
    const list = arrivals(
      900,
      () => random() * 5,
      () => LATENCY_MS + random() * 3,
    );
    const start = list[0]?.atMs ?? 0;
    // A 150 ms long task every 2 s: the snapshots of each wait in the queue.
    const hitches: Stall[] = [3_000, 5_000, 7_000, 9_000, 11_000].map((at) => ({
      fromMs: start + at,
      toMs: start + at + 150,
      kind: "hitch",
    }));
    const subject = clock();
    const frames = play(subject, list, 60, list.at(-1)?.atMs ?? 0, hitches);
    expectSettled(subject, frames, start + 11_150 + 500);
    // And between hitches the delay never rose either.
    expect(subject.targetDelayMs).toBe(100);
  });

  it("snaps no further than the newest snapshot when the tab returns to a silent server", () => {
    const subject = clock();
    for (let tick = 1; tick <= 120; tick += 1) {
      subject.snapshot(1_000 + tick * TICK_MS + LATENCY_MS, tick, 1_000 + tick * TICK_MS);
      subject.advance(1_000 + tick * TICK_MS + LATENCY_MS + 1);
    }
    // Hidden for 2 s; the stream stopped too (a server stall). The present
    // has run on far past tick 120, the playback must not.
    const back = 1_000 + 120 * TICK_MS + LATENCY_MS + 2_000;
    expect(subject.estimatedServerTick(back) - 6).toBeGreaterThan(120);
    expect(subject.advance(back)).toBeLessThanOrEqual(120);
    expect(subject.advance(back + TICK_MS)).toBeLessThanOrEqual(120);
    // The stream resumes: the playback moves on from there, no saw-tooth.
    let previous = subject.playbackTick;
    for (let index = 1; index <= 60; index += 1) {
      const tick = 120 + index;
      subject.snapshot(back + index * TICK_MS, tick, 1_000 + tick * TICK_MS + 2_000);
      const playback = subject.advance(back + index * TICK_MS + 1);
      expect(playback).toBeLessThanOrEqual(tick);
      expect(playback).toBeGreaterThanOrEqual(previous);
      previous = playback;
    }
  });

  it("snaps after a long gap instead of crawling", () => {
    const subject = clock();
    subject.snapshot(1_000, 10, 0);
    subject.advance(1_000);
    subject.advance(1_016);
    // A reconnect: the server is minutes ahead now.
    subject.snapshot(1_032, 10_000, 9_990 * TICK_MS);
    const tick = subject.advance(1_033);
    expect(10_000 - tick).toBeLessThan(SNAP_TICKS);
  });

  it("does not stay ahead of the snapshots when the client clock runs fast", () => {
    // The client clock gains 300 ppm on the server's: offsets grow 0.3 ms/s.
    const subject = clock();
    let starved = 0;
    for (let tick = 1; tick <= 60 * 600; tick += 1) {
      const serverTimeMs = tick * TICK_MS;
      const clientMs = serverTimeMs * 1.0003 + LATENCY_MS;
      subject.snapshot(clientMs, tick, serverTimeMs);
      const playback = subject.advance(clientMs + 1);
      if (playback >= subject.latestTick - 0.5) starved += 1;
    }
    // Ten minutes in, the playback still keeps a buffer.
    expect(starved).toBeLessThan(60);
  });

  it("estimates the present from the newest snapshot and the clock offset", () => {
    const subject = clock();
    expect(subject.estimatedServerTick(5_000)).toBe(0);
    subject.snapshot(1_050, 60, 1_000);
    expect(subject.estimatedServerTick(1_050)).toBe(60);
    expect(subject.estimatedServerTick(1_050 + 500)).toBeCloseTo(90, 6);
    subject.reset();
    expect(subject.estimatedServerTick(2_000)).toBe(0);
    expect(subject.targetDelayMs).toBe(100);
  });

  it("plays a replay at its speed: ticks run that much faster, smoothly", () => {
    for (const speed of [2, 4, 8]) {
      const subject = clock();
      subject.setRate(speed);
      // A replay frame every 50 ms, each carrying 3 × speed ticks.
      const list: Arrival[] = [];
      for (let index = 1; index <= 200; index += 1)
        list.push({
          atMs: 1_000 + index * 50 + LATENCY_MS,
          tick: index * 3 * speed,
          serverTimeMs: 1_000 + index * 50,
        });
      const frames = play(subject, list, 60, list.at(-1)?.atMs ?? 0);
      const observed = rates(frames).map((rate) => rate / speed);
      expect(observed.length).toBeGreaterThan(100);
      for (const rate of observed) {
        expect(rate).toBeGreaterThanOrEqual(1 - FAST_RATE_ADJUSTMENT - 1e-9);
        expect(rate).toBeLessThanOrEqual(1 + FAST_RATE_ADJUSTMENT + 1e-9);
      }
      // The estimated present runs at the replay's speed too.
      subject.snapshot(20_000, 9_000, 20_000);
      expect(subject.estimatedServerTick(20_000 + 500)).toBeCloseTo(9_000 + 30 * speed, 6);
    }
  });

  it("ignores a playback rate that is not a positive finite number", () => {
    const subject = clock();
    for (const rate of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) subject.setRate(rate);
    subject.snapshot(1_050, 60, 1_000);
    expect(subject.estimatedServerTick(1_050 + 500)).toBeCloseTo(90, 6);
  });
});
