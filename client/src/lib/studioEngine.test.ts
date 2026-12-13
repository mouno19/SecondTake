import { describe, expect, it } from 'vitest';
import { RATE, repairGap, makeExample, encodeWav } from './studioEngine';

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
