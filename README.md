# Snapshot playback

Smooth movement for remote players in multiplayer games, even when the connection isn't smooth. It comes from [Dead Sector](https://playdeadsector.com), my multiplayer browser shooter, and has no runtime dependencies. I built it with Claude Code: I directed the work, playtested it in the live game and kept fixing what felt wrong.

**[Try the demo](https://gutovec18.github.io/snapshot-playback/)**

## The problem

A game server sends snapshots of where everyone is at a steady rate, but they don't arrive that way. Some come late, some come in bunches. If you draw each player at the newest snapshot, they stutter and jump.

The usual fix is to draw remote players slightly in the past and interpolate between two snapshots. The harder part is choosing *which* moment to draw on each frame. The first version recalculated it from the newest snapshot every time, so every bit of network jitter still showed on screen.

## How it works

`PlaybackClock` moves the drawn tick forward with real time and only steers it toward where it should be.

- **Small errors** are corrected by running up to 6% faster or slower, which is hard to notice.
- **Large errors**, such as after a lag spike, are corrected by up to 30%. Beyond 60 ticks it jumps.
- **The delay adapts.** It grows when snapshots arrive late and shrinks again over a few seconds.
- **Nothing is guessed.** Playback never runs past the newest snapshot and never goes backwards. If the data runs out, it waits.
- **A hidden tab or slow frame** isn't mistaken for network lag.

In Dead Sector's own benchmark (simulated clean connection, 60 fps), playback was more than 10% off real time in 58.7% of frames with the old clock and 1.2% with this one.

## Usage

```ts
import { interpolateVector, PlaybackClock, SnapshotBuffer } from "./src/index.js";

const clock = new PlaybackClock({
  tickRate: 60,
  snapshotIntervalMs: 50,
  baseDelayMs: 100,
  maximumDelayMs: 250,
});
const player = new SnapshotBuffer(interpolateVector);

socket.addEventListener("message", (event) => {
  const { tick, serverTimeMs, position } = JSON.parse(event.data);
  clock.snapshot(performance.now(), tick, serverTimeMs);
  player.push(tick, position);
});

function frame() {
  const tick = clock.advance(performance.now());
  const position = player.sample(tick);
  if (position) draw(position);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
```

Snapshots must be passed in order. Over WebSockets they already are.

## Run the demo locally

The demo is also [online](https://gutovec18.github.io/snapshot-playback/). To run it yourself, you need Node.js 22.12 or newer.

```bash
npm install
npm run dev
```

The demo simulates a server with jitter, packet loss and lag spikes, and shows raw snapshots next to the playback clock.

`npm test` runs the tests, which play simulated connections through the clock: jitter, retransmits, hidden tabs, long frames and clocks that drift apart.

## Limits

- Remote players are always drawn slightly in the past, so the server needs lag compensation if shots should land where players see them.
- It doesn't predict the local player. That needs client-side prediction, which depends on the game's movement code.

## License

[MIT](LICENSE)
