import test from "node:test";
import assert from "node:assert/strict";
import { parseMIDIArrayBuffer } from "../src/features/audio/midi.ts";
import { pianoSamples } from "../src/features/audio/pianoSamples.ts";

function parse(events, rest = 0) {
  const track = [...events, rest, 0xff, 0x2f, 0];
  // Format 0, 100 ticks per quarter note. Each tick is initially 5 ms.
  const bytes = Uint8Array.of(
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 100,
    0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, track.length, ...track,
  );
  return parseMIDIArrayBuffer(bytes.buffer);
}

test("same key on two channels and repeated strikes keep separate releases", () => {
  const { notes } = parse([
    0, 0x90, 60, 90,
    10, 0x91, 60, 45,
    10, 0x90, 60, 75,
    10, 0x81, 60, 0,
    10, 0x80, 60, 0,
    20, 0x90, 60, 0,
  ]);
  assert.deepEqual(
    notes.map(n => [n.velocity, Math.round(n.duration * 1000)]),
    [[90, 200], [45, 100], [75, 200]],
  );
});

test("skip SysEx and retain a short grace note across a tempo change", () => {
  const { notes } = parse([
    0, 0xf0, 2, 1, 0xf7,
    0, 0x90, 72, 101,
    1, 0xff, 0x51, 3, 15, 66, 64,
    2, 0x80, 72, 0,
  ]);
  assert.equal(notes[0].duration, 0.025);
});

test("reject truncated and oversized SysEx lengths", () => {
  assert.throws(() => parse([0, 0xf7, 10, 1]), /Truncated SysEx/);
  assert.throws(
    () => parse([0, 0xf0, 0xff, 0xff, 0xff, 0xff, 1]),
    /variable-length/,
  );
});

test("all 30 minor-third sample roots are mapped", () => {
  for (let midi = 21; midi <= 108; midi += 3) {
    const pitch = ["C", "D#", "F#", "A"][(midi % 12) / 3];
    const key = pitch + (Math.floor(midi / 12) - 1);
    assert.equal(pianoSamples[key], key.replace("#", "s") + ".mp3");
  }
});

test("end-of-track rests reserve room for the piano release", () => {
  const data = parse([0, 0x90, 60, 90, 100, 0x80, 60, 0], 100);
  assert.equal(data.notes[0].duration, 0.5);
  assert.equal(data.duration, 1);
});
