export function parseMIDIArrayBuffer(buffer: ArrayBuffer): MidiData {
  const view = new DataView(buffer);
  let offset = 0;

  function readString(length: number) {
    let str = "";
    for (let i = 0; i < length; i++) {
      str += String.fromCharCode(view.getUint8(offset++));
    }
    return str;
  }

  function readVarInt() {
    let value = 0;
    for (let i = 0; i < 4; i++) {
      const byte = view.getUint8(offset++);
      value = (value << 7) | (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
    throw new Error("Invalid MIDI variable-length quantity");
  }

  const header = readString(4);
  if (header !== "MThd") throw new Error("Invalid MIDI Header");

  const headerLength = view.getUint32(offset);
  offset += 4;
  offset += headerLength;
  const numTracks = view.getUint16(10);
  const timeDivision = view.getUint16(12);
  if (!timeDivision || (timeDivision & 0x8000)) {
    throw new Error("Expected a MIDI file with ticks per quarter note.");
  }
  const ticksPerQuarterNote = timeDivision;
  let lastTrackTick = 0;
  const rawNotes: RawMidiNote[] = [];
  const tempoEvents: TempoEvent[] = [{ tick: 0, tempo: 500000 }];

  for (let t = 0; t < numTracks; t++) {
    if (offset >= buffer.byteLength) break;
    const trackHeader = readString(4);
    if (trackHeader !== "MTrk") break;

    const trackLength = view.getUint32(offset);
    offset += 4;
    const trackEnd = offset + trackLength;
    let currentTick = 0;
    let runningStatus: number | null = null;
    const openNotes = new Map<number, OpenMidiNote[]>();

    while (offset < trackEnd) {
      const deltaTime = readVarInt();
      currentTick += deltaTime;

      let status = view.getUint8(offset);
      if (status >= 0x80) {
        runningStatus = status < 0xf0 ? status : null;
        offset++;
      } else if (runningStatus !== null) {
        status = runningStatus;
      } else {
        break;
      }

      const command = status & 0xf0;
      if (command === 0x90 || command === 0x80) {
        const note = view.getUint8(offset++);
        const velocity = view.getUint8(offset++);
        const key = (status & 0x0f) * 128 + note;
        const pending = openNotes.get(key) ?? [];
        if (command === 0x90 && velocity > 0) {
          pending.push({ note, tick: currentTick, velocity });
          openNotes.set(key, pending);
        } else {
          // Pair repeated strikes in onset order, independently per channel.
          const start = pending.shift();
          if (!pending.length) openNotes.delete(key);
          if (start) {
            rawNotes.push({
              midi: note,
              startTick: start.tick,
              endTick: currentTick,
              durationTicks: currentTick - start.tick,
              velocity: start.velocity,
              track: t,
            });
          }
        }
      } else if (status === 0xf0 || status === 0xf7) {
        const length = readVarInt();
        if (offset + length > trackEnd) throw new Error("Truncated SysEx");
        offset += length;
      } else if (status === 0xff) {
        const metaType = view.getUint8(offset++);
        const metaLen = readVarInt();
        if (metaType === 0x51 && metaLen === 3) {
          const tempo = (view.getUint8(offset) << 16) |
            (view.getUint8(offset + 1) << 8) |
            view.getUint8(offset + 2);
          tempoEvents.push({ tick: currentTick, tempo });
        }
        offset += metaLen;
        if (metaType === 0x2f) {
          lastTrackTick = Math.max(lastTrackTick, currentTick);
          offset = trackEnd;
          break;
        }
      } else if (
        (status & 0xf0) === 0xa0 ||
        (status & 0xf0) === 0xb0 ||
        (status & 0xf0) === 0xe0
      ) {
        offset += 2;
      } else if ((status & 0xf0) === 0xc0 || (status & 0xf0) === 0xd0) {
        offset += 1;
      } else {
        break;
      }
    }
  }

  tempoEvents.sort((a, b) => a.tick - b.tick);

  function tickToSeconds(tick: number) {
    let time = 0;
    let prevTick = 0;
    let currentTempo = 500000;

    for (const event of tempoEvents) {
      if (tick <= event.tick) break;
      time += ((event.tick - prevTick) / ticksPerQuarterNote) *
        (currentTempo / 1000000);
      prevTick = event.tick;
      currentTempo = event.tempo;
    }
    time += ((tick - prevTick) / ticksPerQuarterNote) *
      (currentTempo / 1000000);
    return time;
  }

  const parsedNotes = rawNotes
    .map((note) => {
      const startTime = tickToSeconds(note.startTick);
      const endTime = tickToSeconds(note.endTick);
      return {
        midi: note.midi,
        time: startTime,
        duration: endTime > startTime ? endTime - startTime : 0.001,
        velocity: note.velocity,
        track: note.track,
      };
    })
    .sort((a, b) => a.time - b.time);

  const duration = parsedNotes.reduce(
    (max, note) => Math.max(max, note.time + note.duration),
    tickToSeconds(lastTrackTick),
  );
  return { notes: parsedNotes, duration };
}
