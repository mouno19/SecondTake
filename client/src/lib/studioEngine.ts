/** Browser-only, conservative repair of already-normalized mono audio. */
export const RATE = 16000;
const MAX_SAMPLES = 60 * RATE;
const ANCHOR = RATE / 2;
const EXCLUSION = RATE / 20;
const MIN_SCORE = 0.62;
const MIN_MARGIN = 0.07;
const MIN_ANCHOR_STD = 15 / 32768;
const MIN_FILL_RMS = 18 / 32768;

function validate(samples: Float32Array, name: string): void {
  if (!(samples instanceof Float32Array) || samples.length === 0) {
    throw new Error(`${name} must be a nonempty mono Float32Array at 16 kHz.`);
  }
  if (samples.length > MAX_SAMPLES) {
    throw new Error('Clips must be no longer than 60 seconds.');
  }
  for (let i = 0; i < samples.length; i++) {
    if (!Number.isFinite(samples[i])) throw new Error(`${name} contains a non-finite sample.`);
  }
}

/** In-place radix-2 FFT. No browser APIs, network, or external DSP dependency. */
function fft(real: Float64Array, imag: Float64Array, inverse = false): void {
  const n = real.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [real[i], real[j]] = [real[j], real[i]];
      [imag[i], imag[j]] = [imag[j], imag[i]];
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const angle = (inverse ? 2 : -2) * Math.PI / size;
    const stepR = Math.cos(angle), stepI = Math.sin(angle);
    const half = size / 2;
    for (let base = 0; base < n; base += size) {
      let wr = 1, wi = 0;
      for (let j = 0; j < half; j++) {
        const a = base + j, b = a + half;
        const tr = wr * real[b] - wi * imag[b];
        const ti = wr * imag[b] + wi * real[b];
        real[b] = real[a] - tr; imag[b] = imag[a] - ti;
        real[a] += tr; imag[a] += ti;
        const nextR = wr * stepR - wi * stepI;
        wi = wr * stepI + wi * stepR; wr = nextR;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { real[i] /= n; imag[i] /= n; }
}

function makeLocator(backup: Float32Array): (anchor: Float32Array) => number {
  if (backup.length < ANCHOR) throw new Error('Insufficient shared sound in the backup.');
  let size = 1;
  while (size < backup.length + ANCHOR - 1) size *= 2;
  const br = new Float64Array(size), bi = new Float64Array(size);
  br.set(backup);
  fft(br, bi);
  const sums = new Float64Array(backup.length + 1);
  const squares = new Float64Array(backup.length + 1);
  for (let i = 0; i < backup.length; i++) {
    sums[i + 1] = sums[i] + backup[i];
    squares[i + 1] = squares[i] + backup[i] * backup[i];
  }
  return (anchor) => {
    const m = anchor.length;
    let mean = 0;
    for (const sample of anchor) mean += sample;
    mean /= m;
    const ar = new Float64Array(size), ai = new Float64Array(size);
    let energy = 0;
    for (let i = 0; i < m; i++) {
      const value = anchor[i] - mean;
      ar[m - 1 - i] = value;
      energy += value * value;
    }
    if (Math.sqrt(energy / m) < MIN_ANCHOR_STD) {
      throw new Error('Insufficient shared sound near the selected interval. Original unchanged.');
    }
    fft(ar, ai);
    for (let i = 0; i < size; i++) {
      const r = ar[i] * br[i] - ai[i] * bi[i];
      ai[i] = ar[i] * bi[i] + ai[i] * br[i]; ar[i] = r;
    }
    fft(ar, ai, true);
    const count = backup.length - m + 1;
    const scores = new Float64Array(count);
    let best = 0, index = 0;
    for (let i = 0; i < count; i++) {
      const sum = sums[i + m] - sums[i];
      const variance = Math.max(0, squares[i + m] - squares[i] - sum * sum / m);
      // Near-silent candidates are not evidence, even if normalized correlation is large.
      const score = variance / m < MIN_ANCHOR_STD ** 2 ? 0
        : Math.min(1, Math.abs(ar[i + m - 1]) / Math.sqrt(variance * energy));
      scores[i] = score;
      if (score > best) { best = score; index = i; }
    }
    let runnerUp = 0;
    for (let i = 0; i < count; i++) {
      if (Math.abs(i - index) > EXCLUSION) runnerUp = Math.max(runnerUp, scores[i]);
    }
    if (best < MIN_SCORE || best - runnerUp < MIN_MARGIN) {
      throw new Error('No unique, reliable match in both recordings. Original unchanged.');
    }
    return index;
  };
}

/**
 * Match the half-second anchors on BOTH sides independently. Times are seconds;
 * backup times refer to that clip's own timeline. Throws rather than guessing.
 * Only the selected, sample-rounded interval is replaced; inputs are never edited.
 */
export function repairGap(
  primary: Float32Array, backup: Float32Array, start: number, end: number,
): { samples: Float32Array; backupStart: number; backupEnd: number } {
  validate(primary, 'Primary'); validate(backup, 'Backup');
  if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error('Invalid timestamps.');
  const a = Math.round(start * RATE), b = Math.round(end * RATE);
  if (a < ANCHOR || a >= b || b > primary.length - ANCHOR) {
    throw new Error('Leave at least half a second of audio on both sides of the gap.');
  }
  const locate = makeLocator(backup);
  const left = locate(primary.subarray(a - ANCHOR, a)) + ANCHOR;
  const right = locate(primary.subarray(b, b + ANCHOR));
  if (right <= left || Math.abs((right - left) - (b - a)) > RATE * 0.008) {
    throw new Error('The recordings disagree about timing. Original unchanged.');
  }
  let energy = 0;
  for (let i = left; i < right; i++) energy += backup[i] * backup[i];
  if (Math.sqrt(energy / (right - left)) < MIN_FILL_RMS) {
    throw new Error('The backup interval is also silent or too quiet. Original unchanged.');
  }
  const samples = primary.slice();
  const length = b - a, sourceLength = right - left;
  for (let i = 0; i < length; i++) {
    // Tiny recording-clock discrepancies only; never synthesize missing speech.
    const position = length === 1 ? 0 : i * (sourceLength - 1) / (length - 1);
    const low = Math.floor(position), fraction = position - low;
    samples[a + i] = backup[left + low] * (1 - fraction)
      + backup[left + Math.min(low + 1, sourceLength - 1)] * fraction;
  }
  return { samples, backupStart: left / RATE, backupEnd: right / RATE };
}

/** A deterministic, clearly synthesized plucked/chiming texture, not user audio. */
export function makeExample(): { primary: Float32Array; backup: Float32Array; start: number; end: number } {
  const clean = new Float32Array(8 * RATE);
  const notes = [261.63, 329.63, 392, 523.25, 440, 293.66, 349.23, 587.33,
    659.25, 392, 493.88, 349.23, 523.25, 293.66, 440, 698.46, 329.63, 587.33, 261.63, 523.25];
  let random = 47, phase = 0, texture = 0;
  for (let i = 0; i < clean.length; i++) {
    const t = i / RATE, note = Math.floor(t / 0.4), local = t - note * 0.4;
    const frequency = notes[note] * (1 + 0.035 * local + 0.003 * Math.sin(t * 13));
    phase += 2 * Math.PI * frequency / RATE;
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    texture = texture * 0.72 + ((random / 4294967296) * 2 - 1) * 0.28;
    const attack = 1 - Math.exp(-local * 220);
    const envelope = attack * Math.exp(-local * (4.5 + note * 0.09));
    const tail = Math.min(1, (8 - t) / 0.2);
    clean[i] = tail * envelope * (0.24 * Math.sin(phase)
      + 0.075 * Math.sin(phase * 2.003) + 0.04 * Math.sin(phase * 3.017)
      + 0.075 * texture * Math.exp(-local * 12));
  }
  const primary = clean.slice();
  primary.fill(0, 3 * RATE, 4 * RATE);
  return { primary, backup: clean.slice(RATE / 2), start: 3, end: 4 };
}

/** Encode 16 kHz mono PCM16 WAV; finite out-of-range samples saturate safely. */
export function encodeWav(samples: Float32Array): Blob {
  validate(samples, 'Audio');
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, 'RIFF'); view.setUint32(4, buffer.byteLength - 8, true);
  text(8, 'WAVE'); text(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}
