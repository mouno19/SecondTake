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

function makeLocator(
  backup: Float32Array, minScore = MIN_SCORE, minMargin = MIN_MARGIN,
): (anchor: Float32Array) => number {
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
    if (best < minScore || best - runnerUp < minMargin) {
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

/** Positive correlation and an affine fit tolerate modest gain, DC and noise. */
function pauseMatch(primary: Float32Array, backup: Float32Array, start: number, end: number, offset: number) {
  let p = 0, b = 0, pp = 0, bb = 0, pb = 0;
  const n = end - start;
  for (let i = start; i < end; i++) {
    const x = primary[i], y = backup[i + offset];
    p += x; b += y; pp += x * x; bb += y * y; pb += x * y;
  }
  const pv = Math.max(0, pp - p * p / n), bv = Math.max(0, bb - b * b / n);
  const covariance = pb - p * b / n;
  const audible = pv / n >= MIN_ANCHOR_STD ** 2 && bv / n >= MIN_ANCHOR_STD ** 2;
  const gain = bv > 0 ? covariance / bv : 0;
  return {
    score: audible ? covariance / Math.sqrt(pv * bv) : 0,
    audible, gain, dc: (p - gain * b) / n, variance: pv / n,
  };
}

/**
 * Recover audio DELETED by a recorder pause (not a silent interval).
 * All timestamps are seconds on their respective input timelines. The returned
 * join is the refined primary splice, not the user's approximate mark.
 * Search within ±0.5 s of the mark, constrained to leave 0.5 s on each side.
 * If distant anchors cannot be matched, try ±0.2 s instead; never discard strong
 * contradictory local evidence to force a result from a smaller window.
 * Unique guarded anchors establish separate offsets; local acoustic evidence
 * must establish one sharp change between them. No stretching or crossfade:
 * clean same-master recordings recover sample-exactly. Different microphones,
 * clock drift, silence or codec damage can make a cut unknowable: refuse rather
 * than duplicate/skip speech. Inputs and the restored output are limited to 60 s.
 */
export function recoverPause(
  primary: Float32Array, backup: Float32Array, joinSeconds: number,
): { samples: Float32Array; backupStart: number; backupEnd: number; join: number } {
  validate(primary, 'Primary'); validate(backup, 'Backup');
  if (!Number.isFinite(joinSeconds) || joinSeconds < 0 || joinSeconds > primary.length / RATE) {
    throw new Error('Choose a pause mark within the primary recording. Original unchanged.');
  }
  const mark = Math.round(joinSeconds * RATE);
  let low = Math.max(ANCHOR, mark - RATE / 2);
  let high = Math.min(primary.length - ANCHOR, mark + RATE / 2);
  if (low > high) {
    throw new Error('Leave at least half a second of audio on both sides of the actual pause. Original unchanged.');
  }
  // Never let an anchor straddle ANY candidate cut. 300 ms plus a 25 ms guard
  // still fits when the actual join has only the minimum half-second context.
  const guard = Math.round(RATE * 0.025), length = Math.round(RATE * 0.3);
  const locate = makeLocator(backup, 0.85, 0.1);
  let leftEnd = low - guard, leftStart = leftEnd - length;
  let rightStart = high + guard, rightEnd = rightStart + length;
  let leftOffset: number, rightOffset: number;
  try {
    leftOffset = locate(primary.subarray(leftStart, leftEnd)) - leftStart;
    rightOffset = locate(primary.subarray(rightStart, rightEnd)) - rightStart;
  } catch (error) {
    low = Math.max(ANCHOR, mark - Math.round(RATE * 0.2));
    high = Math.min(primary.length - ANCHOR, mark + Math.round(RATE * 0.2));
    if (low > high) throw error;
    leftEnd = low - guard; leftStart = leftEnd - length;
    rightStart = high + guard; rightEnd = rightStart + length;
    leftOffset = locate(primary.subarray(leftStart, leftEnd)) - leftStart;
    rightOffset = locate(primary.subarray(rightStart, rightEnd)) - rightStart;
  }
  const duration = rightOffset - leftOffset;
  if (duration < Math.round(0.1 * RATE)) {
    throw new Error('No credible deleted pause of at least 0.1 seconds was found. Check the recordings and mark. Original unchanged.');
  }
  if (primary.length + duration > MAX_SAMPLES) {
    throw new Error('Restoring this pause would exceed the 60-second total output limit. Use shorter clips. Original unchanged.');
  }
  if (low + leftOffset < 0 || high + rightOffset > backup.length) {
    throw new Error('The backup does not cover the pause and both sides. Original unchanged.');
  }
  const leftFit = pauseMatch(primary, backup, leftStart, leftEnd, leftOffset);
  const rightFit = pauseMatch(primary, backup, rightStart, rightEnd, rightOffset);
  if (leftFit.score < 0.85 || rightFit.score < 0.85) {
    throw new Error('The recordings do not share reliable forward audio on both sides. Original unchanged.');
  }
  // Offset-specific prediction residuals: the minimum cumulative difference is
  // the change point. The mark is NOT used as a tie breaker or insertion point.
  const costs = new Float64Array(high - low + 1);
  const scale = Math.max(MIN_ANCHOR_STD ** 2, (leftFit.variance + rightFit.variance) / 2);
  let cost = 0, best = 0, cut = low;
  for (let i = low; i < high; i++) {
    const a = primary[i] - (leftFit.gain * backup[i + leftOffset] + leftFit.dc);
    const b = primary[i] - (rightFit.gain * backup[i + rightOffset] + rightFit.dc);
    cost += (a * a - b * b) / scale;
    costs[i - low + 1] = cost;
    if (cost < best) { best = cost; cut = i + 1; }
  }
  // A broad minimum (e.g. silence at the cut) has no defensible splice time.
  // Scale the plausibility band by measured prediction noise, not by the full
  // energy of the anchor speech. The latter overstates uncertainty when loud
  // words surround a quieter but accurately aligned join. Keep an energy floor
  // even for bit-identical sources; a silent/ambiguous plateau still cannot pass.
  const residualFraction = Math.max(1 - leftFit.score ** 2, 1 - rightFit.score ** 2);
  const costBand = RATE * 0.005 * Math.min(1, Math.max(0.1, 4 * residualFraction));
  let first = high, last = low;
  for (let i = low; i <= high; i++) {
    if (costs[i - low] <= best + costBand) { first = Math.min(first, i); last = i; }
  }
  const uncertain = 'Cannot pinpoint one reliable pause boundary near that mark. Move the mark or use cleaner shared audio. Original unchanged.';
  if (last - first > RATE * 0.008) throw new Error(uncertain);

  const verify = (start: number, end: number, expected: number, other: number, strict: boolean) => {
    const match = pauseMatch(primary, backup, start, end, expected);
    const alternative = pauseMatch(primary, backup, start, end, other);
    if (strict && (!match.audible || match.score < 0.85 || match.score - alternative.score < 0.15)) {
      throw new Error(uncertain);
    }
    if (match.audible && (match.score < 0.75 || alternative.score > match.score + 0.1)) {
      throw new Error('Audio near the pause has inconsistent timing or damage. Original unchanged.');
    }
  };
  // Directly adjacent evidence guards against codec/cut damage or a second
  // edit. Longer local blocks reject contradictory evidence elsewhere in the
  // search window, even if the distant anchors happen to agree.
  const near = Math.round(RATE * 0.01), block = Math.round(RATE * 0.02);
  verify(cut - near, cut, leftOffset, rightOffset, true);
  verify(cut, cut + near, rightOffset, leftOffset, true);
  for (let end = cut; end - block >= low; end -= block) {
    verify(end - block, end, leftOffset, rightOffset, false);
  }
  for (let start = cut; start + block <= high; start += block) {
    verify(start, start + block, rightOffset, leftOffset, false);
  }
  const backupStart = cut + leftOffset, backupEnd = cut + rightOffset;
  let energy = 0;
  for (let i = backupStart; i < backupEnd; i++) energy += backup[i] * backup[i];
  if (Math.sqrt(energy / duration) < MIN_FILL_RMS) {
    throw new Error('The recovered backup interval is silent or too quiet. Original unchanged.');
  }
  const samples = new Float32Array(primary.length + duration);
  samples.set(primary.subarray(0, cut));
  samples.set(backup.subarray(backupStart, backupEnd), cut);
  samples.set(primary.subarray(cut), cut + duration);
  return { samples, backupStart: backupStart / RATE, backupEnd: backupEnd / RATE, join: cut / RATE };
}

/** A deterministic, clearly synthesized plucked/chiming texture, not user audio. */
export function makeExample(mode: 'gap' | 'pause' = 'gap'): { primary: Float32Array; backup: Float32Array; start: number; end: number } {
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
  if (mode === 'pause') {
    const join = Math.round(3.3 * RATE), omitted = RATE;
    const primary = new Float32Array(clean.length - omitted);
    primary.set(clean.subarray(0, join));
    primary.set(clean.subarray(join + omitted), join);
    return { primary, backup: clean.slice(RATE / 2), start: join / RATE, end: join / RATE };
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
