import { describe, expect, it } from 'vitest';
import { RATE, repairGap, recoverPause, makeExample, encodeWav } from './studioEngine';

// Deterministic test-only signal, never a user-audio fixture.
function signal(seconds = 5, seed = 731): Float32Array {
  const data = new Float32Array(seconds * RATE);
  let state = seed;
  for (let i = 0; i < data.length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    data[i] = (state / 4294967296 * 2 - 1) * 0.2;
  }
  return data;
}
function fixture() {
  const clean = signal();
  const primary = clean.slice(); primary.fill(0, 2 * RATE, 3 * RATE);
  return { clean, primary, backup: clean.slice(RATE / 2) };
}
function equalSamples(a: Float32Array, b: Float32Array) {
  expect(a.length).toBe(b.length);
  // Fast exact comparison rather than enormous assertion snapshots.
  expect(a.every((sample, i) => Object.is(sample, b[i]))).toBe(true);
}

describe('repairGap', () => {
  it('recovers the actual backup samples and both offset timestamps without changing either input', () => {
    const { clean, primary, backup } = fixture();
    const original = primary.slice(), backupOriginal = backup.slice();
    const result = repairGap(primary, backup, 2, 3);
    expect(result.backupStart).toBe(1.5); expect(result.backupEnd).toBe(2.5);
    expect(result.samples).not.toBe(primary);
    equalSamples(result.samples, clean);
    equalSamples(result.samples.subarray(0, 2 * RATE), original.subarray(0, 2 * RATE));
    equalSamples(result.samples.subarray(3 * RATE), original.subarray(3 * RATE));
    equalSamples(primary, original); equalSamples(backup, backupOriginal);
  });

  it('finds anchors with gain, DC offset and small independent recording noise', () => {
    const { clean, primary, backup } = fixture();
    const noise = signal(4.5, 29);
    for (let i = 0; i < backup.length; i++) backup[i] = backup[i] * 0.65 + 0.02 + noise[i] * 0.05;
    const result = repairGap(primary, backup, 2, 3);
    expect(result.backupStart).toBe(1.5); expect(result.backupEnd).toBe(2.5);
    equalSamples(result.samples.subarray(2 * RATE, 3 * RATE), backup.subarray(1.5 * RATE, 2.5 * RATE));
    equalSamples(result.samples.subarray(0, 2 * RATE), clean.subarray(0, 2 * RATE));
  });

  it('repairs the musical synthetic example at 3–4 seconds with a half-second offset', () => {
    const { primary, backup, start, end } = makeExample();
    const result = repairGap(primary, backup, start, end);
    expect(start).toBe(3); expect(end).toBe(4);
    expect(result.backupStart).toBe(2.5); expect(result.backupEnd).toBe(3.5);
    equalSamples(result.samples.subarray(3 * RATE, 4 * RATE), backup.subarray(2.5 * RATE, 3.5 * RATE));
    expect(primary.subarray(3 * RATE, 4 * RATE).every(x => x === 0)).toBe(true);
    expect(result.samples.some(x => x !== 0)).toBe(true);
  });

  it('accepts a small timing discrepancy while keeping exact primary duration and outside samples', () => {
    const { primary, backup } = fixture();
    const boundary = 2.5 * RATE, added = 80;
    const shifted = new Float32Array(backup.length + added);
    shifted.set(backup.subarray(0, boundary));
    shifted.set(backup.subarray(boundary), boundary + added);
    const result = repairGap(primary, shifted, 2, 3);
    expect(result.backupEnd).toBe(2.505);
    expect(result.samples.length).toBe(primary.length);
    equalSamples(result.samples.subarray(3 * RATE), primary.subarray(3 * RATE));
    expect(result.samples[2 * RATE]).toBe(shifted[1.5 * RATE]);
    expect(result.samples[3 * RATE - 1]).toBe(shifted[boundary + added - 1]);
  });

  it('rejects disagreeing independent anchor timings instead of stretching a wrong match', () => {
    const { primary, backup } = fixture();
    const boundary = 2.5 * RATE, added = 200;
    const shifted = new Float32Array(backup.length + added);
    shifted.set(backup.subarray(0, boundary)); shifted.set(backup.subarray(boundary), boundary + added);
    expect(() => repairGap(primary, shifted, 2, 3)).toThrow(/timing/);
  });

  it('rejects silence in the matched backup gap even when both anchors match', () => {
    const { primary, backup } = fixture();
    backup.fill(0, 1.5 * RATE, 2.5 * RATE);
    expect(() => repairGap(primary, backup, 2, 3)).toThrow(/also silent/);
    backup.fill(0.0001, 1.5 * RATE, 2.5 * RATE);
    expect(() => repairGap(primary, backup, 2, 3)).toThrow(/too quiet/);
  });

  it('rejects absent shared audio and leaves input arrays unchanged on failure', () => {
    const { primary } = fixture(); const backup = signal(5, 96);
    const p = primary.slice(), b = backup.slice();
    expect(() => repairGap(primary, backup, 2, 3)).toThrow(/unique, reliable/);
    equalSamples(primary, p); equalSamples(backup, b);
  });

  it('requires the second anchor, not just a good left anchor', () => {
    const { primary, backup } = fixture();
    backup.set(signal(0.5, 918), 2.5 * RATE);
    expect(() => repairGap(primary, backup, 2, 3)).toThrow(/unique, reliable/);
  });

  it('rejects nonunique duplicated anchors and periodic signals', () => {
    const { primary, backup } = fixture();
    const duplicated = new Float32Array(backup.length * 2);
    duplicated.set(backup); duplicated.set(backup, backup.length);
    expect(() => repairGap(primary, duplicated, 2, 3)).toThrow(/unique, reliable/);
    const tone = new Float32Array(5 * RATE);
    for (let i = 0; i < tone.length; i++) tone[i] = 0.2 * Math.sin(2 * Math.PI * 440 * i / RATE);
    expect(() => repairGap(tone, tone.slice(), 2, 3)).toThrow(/unique, reliable/);
  });

  it('rejects silent anchors, silent backup, and too-short backup', () => {
    const { primary, backup } = fixture();
    expect(() => repairGap(new Float32Array(primary.length), backup, 2, 3)).toThrow(/Insufficient shared sound/);
    expect(() => repairGap(primary, new Float32Array(backup.length), 2, 3)).toThrow(/unique, reliable/);
    expect(() => repairGap(primary, new Float32Array(100), 2, 3)).toThrow(/Insufficient shared sound/);
  });

  it('validates finite timestamps, edge padding, order, finite samples and 60-second bounds', () => {
    const { primary, backup } = fixture();
    for (const [a, b] of [[NaN, 3], [2, Infinity], [-1, 3], [0.49, 3], [2, 4.51], [3, 2], [2, 2], [2, 2.000001]]) {
      expect(() => repairGap(primary, backup, a, b)).toThrow();
    }
    expect(() => repairGap(new Float32Array(0), backup, 2, 3)).toThrow(/nonempty/);
    expect(() => repairGap(new Float32Array(60 * RATE + 1), backup, 2, 3)).toThrow(/60 seconds/);
    expect(() => repairGap(primary, new Float32Array(60 * RATE + 1), 2, 3)).toThrow(/60 seconds/);
    primary[10] = NaN;
    expect(() => repairGap(primary, backup, 2, 3)).toThrow(/non-finite/);
    primary[10] = 0; backup[20] = Infinity;
    expect(() => repairGap(primary, backup, 2, 3)).toThrow(/non-finite/);
  });
});

function paused(clean = signal(), join = 2, duration = 1, offset = 0.5) {
  const cut = Math.round(join * RATE), removed = Math.round(duration * RATE);
  const primary = new Float32Array(clean.length - removed);
  primary.set(clean.subarray(0, cut));
  primary.set(clean.subarray(cut + removed), cut);
  return { clean, primary, backup: clean.slice(Math.round(offset * RATE)), join, duration, offset };
}

describe('recoverPause', () => {
  it.each([0, 0.5, 1.25])('restores a deleted pause exactly with backup start offset %s', offset => {
    const f = paused(signal(), 2, 1, offset);
    const p = f.primary.slice(), b = f.backup.slice();
    const result = recoverPause(f.primary, f.backup, 2);
    expect(result.join).toBe(2);
    expect(result.backupStart).toBe(2 - offset);
    expect(result.backupEnd).toBe(3 - offset);
    expect(result.samples).not.toBe(f.primary);
    equalSamples(result.samples, f.clean);
    equalSamples(f.primary, p); equalSamples(f.backup, b);
  });

  it('recovers a non-round sample-grid cut with extra leading backup audio', () => {
    const join = 2 + 37 / RATE, duration = 0.35 + 11 / RATE;
    const f = paused(signal(), join, duration, 0);
    const prefix = signal(0.3, 47);
    const backup = new Float32Array(prefix.length + f.clean.length);
    backup.set(prefix); backup.set(f.clean, prefix.length);
    const result = recoverPause(f.primary, backup, join - 0.15);
    expect(result.join).toBe(join);
    expect(result.backupStart).toBe((Math.round(join * RATE) + prefix.length) / RATE);
    expect(result.backupEnd).toBe((Math.round((join + duration) * RATE) + prefix.length) / RATE);
    equalSamples(result.samples, f.clean);
  });

  it.each([-0.15, 0.15])('uses the narrower window when wide anchors lack shared coverage (mark error %s)', error => {
    const f = paused(signal(), 2, 1, 1.25);
    const result = recoverPause(f.primary, f.backup, 2 + error);
    expect(result.join).toBe(2); equalSamples(result.samples, f.clean);
  });

  it.each([-0.5, -0.45, -0.15, 0.15, 0.45, 0.5])('refines a mark displaced by %s seconds without duplicating or skipping samples', error => {
    const f = paused();
    const result = recoverPause(f.primary, f.backup, f.join + error);
    expect(result.join).toBe(f.join);
    expect(result.backupStart).toBe(1.5); expect(result.backupEnd).toBe(2.5);
    equalSamples(result.samples, f.clean);
  });

  it('refuses marks outside the refinement window rather than blindly inserting', () => {
    const f = paused();
    for (const mark of [1.35, 2.65]) expect(() => recoverPause(f.primary, f.backup, mark)).toThrow();
  });

  it.each([0.5, 3.5])('accepts exactly half-second actual context at join %s with rough marks', join => {
    const f = paused(signal(), join, 1, 0);
    const mark = join === 0.5 ? join - 0.15 : join + 0.15;
    const result = recoverPause(f.primary, f.backup, mark);
    expect(result.join).toBe(join); equalSamples(result.samples, f.clean);
  });

  it('accepts one second of primary with exactly half a second on each side', () => {
    const f = paused(signal(2), 0.5, 1, 0);
    const result = recoverPause(f.primary, f.backup, 0.65);
    expect(result.join).toBe(0.5); equalSamples(result.samples, f.clean);
  });

  it('rejects actual joins with less than half-second context', () => {
    for (const join of [0.49, 3.51]) {
      const f = paused(signal(), join, 1, 0);
      expect(() => recoverPause(f.primary, f.backup, join)).toThrow();
    }
  });

  it.each([0.1, 0.125, 2])('accepts credible deleted duration %s, without an aggressive minimum or maximum', duration => {
    const f = paused(signal(6), 2, duration);
    const result = recoverPause(f.primary, f.backup, 2.15);
    expect(result.join).toBe(2);
    expect(result.backupEnd - result.backupStart).toBeCloseTo(duration, 12);
    equalSamples(result.samples, f.clean);
  });

  it('rejects no pause, a sub-100 ms edit and backwards timing', () => {
    const clean = signal();
    expect(() => recoverPause(clean, clean.slice(RATE / 2), 2.15)).toThrow(/No credible deleted pause/);
    const f = paused(clean, 2, 0.099);
    expect(() => recoverPause(f.primary, f.backup, 2)).toThrow(/No credible deleted pause/);
    // Primary has material added relative to the supposed backup, not deleted.
    const deletedBackup = paused(clean, 2, 1, 0).primary;
    expect(() => recoverPause(clean, deletedBackup, 2)).toThrow();
    expect(() => recoverPause(clean, deletedBackup, 2.5)).toThrow(/No credible deleted pause/);
  });

  it('rejects unrelated, repeated and time-reversed backups without mutation', () => {
    const f = paused();
    const duplicated = new Float32Array(f.backup.length * 2);
    duplicated.set(f.backup); duplicated.set(f.backup, f.backup.length);
    for (const backup of [signal(5, 96), duplicated, f.backup.slice().reverse()]) {
      const p = f.primary.slice(), b = backup.slice();
      expect(() => recoverPause(f.primary, backup, 2)).toThrow();
      equalSamples(f.primary, p); equalSamples(backup, b);
    }
  });

  it('rejects periodic ambiguity and silent anchors or recovered audio', () => {
    const tone = new Float32Array(5 * RATE);
    for (let i = 0; i < tone.length; i++) tone[i] = 0.2 * Math.sin(2 * Math.PI * 440 * i / RATE);
    const periodic = paused(tone, 2, 1, 0);
    expect(() => recoverPause(periodic.primary, periodic.backup, 2)).toThrow(/unique, reliable/);
    const f = paused();
    expect(() => recoverPause(new Float32Array(f.primary.length), f.backup, 2)).toThrow(/Insufficient shared sound/);
    expect(() => recoverPause(f.primary, new Float32Array(f.backup.length), 2)).toThrow(/unique, reliable/);
    f.backup.fill(0, 1.5 * RATE, 2.5 * RATE);
    expect(() => recoverPause(f.primary, f.backup, 2)).toThrow(/pinpoint|silent or too quiet/);
  });

  it('rejects an acoustically ambiguous silent cut despite matching distant anchors', () => {
    const clean = signal();
    clean.fill(0, Math.round(1.94 * RATE), Math.round(2.06 * RATE));
    clean.fill(0, Math.round(2.94 * RATE), Math.round(3.06 * RATE));
    const f = paused(clean);
    expect(() => recoverPause(f.primary, f.backup, 2.15)).toThrow(/Cannot pinpoint/);
  });

  it('rejects cut damage and strong contradictory local audio even with good anchors', () => {
    for (const [start, duration] of [[1.97, 0.06], [1.7, 0.06]]) {
      const f = paused();
      f.primary.set(signal(duration, 19), Math.round(start * RATE));
      expect(() => recoverPause(f.primary, f.backup, 2.15)).toThrow(/pinpoint|inconsistent/);
    }
  });

  it('refuses two nearby deletions instead of combining them at one inaccurate splice', () => {
    const f = paused();
    const extra = Math.round(0.2 * RATE), secondCut = Math.round(2.15 * RATE);
    const primary = new Float32Array(f.primary.length - extra);
    primary.set(f.primary.subarray(0, secondCut));
    primary.set(f.primary.subarray(secondCut + extra), secondCut);
    const original = primary.slice();
    expect(() => recoverPause(primary, f.backup, 2.1)).toThrow(/pinpoint|inconsistent/);
    equalSamples(primary, original);
  });

  it('refuses codec-like smearing across the cut and accepts ordinary PCM16 quantization', () => {
    const f = paused();
    const encoded = f.backup.map(x => Math.round(x * 32767) / 32767);
    const result = recoverPause(f.primary, encoded, 1.85);
    expect(result.join).toBe(2);
    const damaged = f.primary.slice();
    for (let i = Math.round(1.98 * RATE); i < Math.round(2.02 * RATE); i++) {
      damaged[i] = 0.25 * (f.primary[i - 1] + f.primary[i] + f.primary[i + 1] + f.primary[i + 2]);
    }
    expect(() => recoverPause(damaged, f.backup, 1.85)).toThrow(/pinpoint|inconsistent/);
  });

  it('handles modest filtering, gain, DC and noise with near-sample-accurate refinement', () => {
    const f = paused();
    const noise = signal(f.backup.length / RATE, 29);
    const original = f.backup.slice();
    for (let i = 0; i < f.backup.length; i++) {
      f.backup[i] = 0.65 * (0.95 * original[i] + 0.05 * original[Math.max(0, i - 1)]) + 0.02 + noise[i] * 0.03;
    }
    const p = f.primary.slice(), b = f.backup.slice();
    const result = recoverPause(f.primary, f.backup, 2.15);
    expect(Math.abs(result.join - 2)).toBeLessThanOrEqual(1 / RATE);
    expect(result.backupEnd - result.backupStart).toBeCloseTo(1, 12);
    const cut = Math.round(result.join * RATE);
    equalSamples(result.samples.subarray(0, cut), p.subarray(0, cut));
    equalSamples(result.samples.subarray(cut, cut + RATE), b.subarray(Math.round(result.backupStart * RATE), Math.round(result.backupEnd * RATE)));
    equalSamples(result.samples.subarray(cut + RATE), p.subarray(cut));
    equalSamples(f.primary, p); equalSamples(f.backup, b);
  });

  it('validates timestamps, input bounds, finite data and insufficient backup', () => {
    const f = paused();
    for (const mark of [NaN, Infinity, -0.01, 4.01]) expect(() => recoverPause(f.primary, f.backup, mark)).toThrow(/mark/);
    expect(() => recoverPause(new Float32Array(), f.backup, 2)).toThrow(/nonempty/);
    expect(() => recoverPause(f.primary, new Float32Array(100), 2)).toThrow(/Insufficient/);
    expect(() => recoverPause(new Float32Array(60 * RATE + 1), f.backup, 2)).toThrow(/60 seconds/);
    expect(() => recoverPause(f.primary, new Float32Array(60 * RATE + 1), 2)).toThrow(/60 seconds/);
    f.primary[0] = NaN;
    expect(() => recoverPause(f.primary, f.backup, 2)).toThrow(/non-finite/);
    f.primary[0] = 0; f.backup[0] = Infinity;
    expect(() => recoverPause(f.primary, f.backup, 2)).toThrow(/non-finite/);
  });

  it('accepts and encodes exactly 60 restored seconds, but refuses one sample over the total limit', async () => {
    const f = paused(signal(60), 2, 1, 0);
    const result = recoverPause(f.primary, f.backup, 2);
    equalSamples(result.samples, f.clean);
    const blob = encodeWav(result.samples);
    expect(blob.size).toBe(44 + 60 * RATE * 2);
    const view = new DataView(await blob.arrayBuffer());
    expect(view.getUint32(40, true)).toBe(60 * RATE * 2);
    const longer = new Float32Array(f.primary.length + 1); longer.set(f.primary);
    expect(() => recoverPause(longer, f.backup, 2)).toThrow(/60-second total output limit/);
  }, 20000);
});

describe('encodeWav', () => {
  it('writes little-endian PCM16 mono WAV metadata, clamping and payload correctly', async () => {
    const samples = new Float32Array([-2, -1, -0.5, 0, 0.5, 1, 2]);
    const original = samples.slice();
    const blob = encodeWav(samples);
    expect(blob.type).toBe('audio/wav'); expect(blob.size).toBe(44 + samples.length * 2);
    const buffer = await blob.arrayBuffer(); const view = new DataView(buffer);
    const tag = (offset: number) => new TextDecoder().decode(new Uint8Array(buffer, offset, 4));
    expect(tag(0)).toBe('RIFF'); expect(tag(8)).toBe('WAVE'); expect(tag(12)).toBe('fmt '); expect(tag(36)).toBe('data');
    expect(view.getUint32(4, true)).toBe(blob.size - 8);
    expect(view.getUint32(16, true)).toBe(16); expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1); expect(view.getUint32(24, true)).toBe(RATE);
    expect(view.getUint32(28, true)).toBe(32000); expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16); expect(view.getUint32(40, true)).toBe(samples.length * 2);
    expect(Array.from({ length: samples.length }, (_, i) => view.getInt16(44 + i * 2, true)))
      .toEqual([-32768, -32768, -16384, 0, 16384, 32767, 32767]);
    equalSamples(samples, original);
  });

  it('accepts exactly 60 seconds and rejects invalid samples or overlong audio', () => {
    expect(encodeWav(new Float32Array(60 * RATE)).size).toBe(44 + 60 * RATE * 2);
    expect(() => encodeWav(new Float32Array(60 * RATE + 1))).toThrow(/60 seconds/);
    expect(() => encodeWav(new Float32Array([NaN]))).toThrow(/non-finite/);
    expect(() => encodeWav(new Float32Array([Infinity]))).toThrow(/non-finite/);
    expect(() => encodeWav(new Float32Array())).toThrow(/nonempty/);
  });
});

it('restores the missing second in the shipped recorder-pause example', () => {
  const { primary, backup, start } = makeExample('pause');
  const restored = recoverPause(primary, backup, start);
  expect(restored.join).toBe(start);
  expect(restored.samples.length - primary.length).toBe(RATE);
  equalSamples(restored.samples.subarray(RATE / 2), backup);
});
