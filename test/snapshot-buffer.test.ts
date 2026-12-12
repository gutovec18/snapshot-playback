import { describe, expect, it } from "vitest";

import { interpolateAngle, interpolateVector, SnapshotBuffer } from "../src/snapshot-buffer.js";

describe("SnapshotBuffer", () => {
  it("returns undefined until the first snapshot", () => {
    expect(new SnapshotBuffer(interpolateVector).sample(1)).toBeUndefined();
  });

  it("interpolates between the two snapshots around a tick", () => {
    const buffer = new SnapshotBuffer(interpolateVector);
    buffer.push(10, { x: 0, y: 0 });
    buffer.push(14, { x: 8, y: 4 });
    buffer.push(16, { x: 8, y: 10 });
    expect(buffer.sample(11)).toEqual({ x: 2, y: 1 });
    expect(buffer.sample(14)).toEqual({ x: 8, y: 4 });
    expect(buffer.sample(15)).toEqual({ x: 8, y: 7 });
  });

  it("holds the first and last snapshot instead of guessing", () => {
    const buffer = new SnapshotBuffer(interpolateVector);
    buffer.push(10, { x: 1, y: 1 });
    buffer.push(12, { x: 5, y: 5 });
    expect(buffer.sample(3)).toEqual({ x: 1, y: 1 });
    expect(buffer.sample(99)).toEqual({ x: 5, y: 5 });
  });

  it("ignores repeated and old snapshots", () => {
    const buffer = new SnapshotBuffer(interpolateVector);
    buffer.push(10, { x: 1, y: 1 });
    buffer.push(10, { x: 9, y: 9 });
    buffer.push(8, { x: 9, y: 9 });
    expect(buffer.sample(10)).toEqual({ x: 1, y: 1 });
  });

  it("drops the oldest snapshots beyond its capacity", () => {
    const buffer = new SnapshotBuffer(interpolateVector, 2);
    for (const tick of [1, 2, 3]) buffer.push(tick, { x: tick, y: 0 });
    expect(buffer.sample(1)).toEqual({ x: 2, y: 0 });
  });
});

describe("interpolateAngle", () => {
  it("turns the short way round", () => {
    const degrees = (value: number): number => (value * Math.PI) / 180;
    expect(interpolateAngle(degrees(350), degrees(10), 0.5)).toBeCloseTo(degrees(360), 9);
    expect(interpolateAngle(degrees(10), degrees(350), 0.5)).toBeCloseTo(degrees(0), 9);
  });
});
