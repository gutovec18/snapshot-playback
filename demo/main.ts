import { PlaybackClock, SnapshotBuffer } from "../src/index.js";
import { Lane } from "./lane.js";
import { SimulatedNetwork, TICK_RATE } from "./network.js";

/** Ticks the player needs to cross the lane once. */
const CROSSING_TICKS = 3 * TICK_RATE;

/** Walks back and forth at constant speed, from 0 to 1. */
function positionAt(tick: number): number {
  const progress = (tick / CROSSING_TICKS) % 2;
  return progress < 1 ? progress : 2 - progress;
}

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (found === null) throw new Error(`Missing #${id}`);
  return found as T;
}

const network = new SimulatedNetwork(performance.now());
const clock = new PlaybackClock({
  tickRate: TICK_RATE,
  snapshotIntervalMs: 50,
  baseDelayMs: 50,
  maximumDelayMs: 400,
});
const buffer = new SnapshotBuffer<number>((from, to, amount) => from + (to - from) * amount);
const lanes = { server: new Lane("server"), raw: new Lane("raw"), clock: new Lane("clock") };

function bindSlider(id: string, format: (value: number) => string, apply: (value: number) => void) {
  const input = element<HTMLInputElement>(id);
  const update = (): void => {
    const value = input.valueAsNumber;
    element(`${id}-value`).textContent = format(value);
    apply(value);
    lanes.raw.resetStatistics();
    lanes.clock.resetStatistics();
  };
  input.addEventListener("input", update);
  update();
}

bindSlider("jitter", (value) => `${value} ms`, (value) => (network.jitterMs = value));
bindSlider("loss", (value) => `${value}%`, (value) => (network.lossRate = value / 100));
bindSlider("rate", String, (value) => {
  network.snapshotsPerSecond = value;
  clock.setSnapshotInterval(1_000 / value);
});
element("spike").addEventListener("click", () => network.lagSpike(performance.now(), 400));

let labelsUpdatedAtMs = 0;

function frame(): void {
  const nowMs = performance.now();
  for (const snapshot of network.receive(nowMs)) {
    clock.snapshot(snapshot.arrivesAtMs, snapshot.tick, snapshot.serverTimeMs);
    buffer.push(snapshot.tick, positionAt(snapshot.tick));
  }

  const serverTick = network.serverTick(nowMs);
  lanes.server.draw(nowMs, serverTick, positionAt(serverTick));
  lanes.raw.draw(nowMs, clock.latestTick, positionAt(clock.latestTick));

  const playbackTick = clock.advance(nowMs);
  lanes.clock.draw(nowMs, playbackTick, buffer.sample(playbackTick) ?? 0);

  if (nowMs - labelsUpdatedAtMs > 250) {
    labelsUpdatedAtMs = nowMs;
    element("raw-uneven").textContent = `${Math.round(lanes.raw.unevenShare * 100)}%`;
    element("clock-uneven").textContent = `${Math.round(lanes.clock.unevenShare * 100)}%`;
    element("clock-delay").textContent = `${Math.round(clock.targetDelayMs)} ms`;
  }
  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
