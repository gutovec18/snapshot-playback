import { TICK_RATE } from "./network.js";

const TRAIL_FRAMES = 40;
const STATISTICS_MS = 5_000;
/** A frame is uneven when movement is more than this far off real time. */
const UNEVEN_THRESHOLD = 0.1;
const PLAYER_RADIUS = 9;

/** Draws the player with a dot for each recent frame, and measures smoothness. */
export class Lane {
  readonly #canvas: HTMLCanvasElement;
  readonly #context: CanvasRenderingContext2D;
  #trail: number[] = [];
  #frames: { readonly timeMs: number; readonly uneven: boolean }[] = [];
  #previous: { readonly timeMs: number; readonly tick: number } | undefined;

  public constructor(name: string) {
    const canvas = document.querySelector<HTMLCanvasElement>(`canvas[data-lane="${name}"]`);
    const context = canvas?.getContext("2d");
    if (!canvas || !context) throw new Error(`Missing canvas for lane "${name}"`);
    this.#canvas = canvas;
    this.#context = context;
  }

  /** The share of recent frames that were uneven, from 0 to 1. */
  public get unevenShare(): number {
    if (this.#frames.length === 0) return 0;
    return this.#frames.filter((frame) => frame.uneven).length / this.#frames.length;
  }

  public draw(timeMs: number, tick: number, position: number): void {
    this.#measure(timeMs, tick);
    this.#trail.push(position);
    if (this.#trail.length > TRAIL_FRAMES) this.#trail.shift();

    const width = this.#canvas.clientWidth;
    const height = this.#canvas.clientHeight;
    const scale = window.devicePixelRatio;
    if (this.#canvas.width !== Math.round(width * scale)) {
      this.#canvas.width = Math.round(width * scale);
      this.#canvas.height = Math.round(height * scale);
    }
    const context = this.#context;
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, width, height);
    context.fillStyle = getComputedStyle(this.#canvas).getPropertyValue("color");

    const toX = (value: number): number =>
      PLAYER_RADIUS + value * (width - PLAYER_RADIUS * 2);
    this.#trail.forEach((value, index) => {
      context.globalAlpha = ((index + 1) / this.#trail.length) * 0.55;
      context.beginPath();
      context.arc(toX(value), height - 12, 2, 0, Math.PI * 2);
      context.fill();
    });
    context.globalAlpha = 1;
    context.beginPath();
    context.arc(toX(position), height / 2 - 6, PLAYER_RADIUS, 0, Math.PI * 2);
    context.fill();
  }

  public resetStatistics(): void {
    this.#frames = [];
  }

  #measure(timeMs: number, tick: number): void {
    const previous = this.#previous;
    this.#previous = { timeMs, tick };
    if (previous === undefined || timeMs <= previous.timeMs) return;
    const realTicks = ((timeMs - previous.timeMs) / 1_000) * TICK_RATE;
    const speed = (tick - previous.tick) / realTicks;
    this.#frames.push({ timeMs, uneven: Math.abs(speed - 1) > UNEVEN_THRESHOLD });
    this.#frames = this.#frames.filter((frame) => timeMs - frame.timeMs < STATISTICS_MS);
  }
}
