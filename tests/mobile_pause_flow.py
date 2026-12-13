"""Independent mobile acceptance test for recorder-pause recovery.

Run against an already-running LOCAL studio (do not deploy):
    python3 tests/mobile_pause_flow.py [http://127.0.0.1:3000/]
Requires numpy, playwright, ffmpeg, and Chromium (PATH or Playwright install).
Only deterministic synthetic recordings are used. External browser requests are
blocked; no production API, accounts, microphone capture, or private files are used.
This deliberately does not import production alignment/repair code. The existing
mobile_upload_flow.py remains the separate silence-gap acceptance test.
"""
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from urllib.parse import urlparse
import wave

import numpy as np
from playwright.sync_api import expect, sync_playwright

RATE = 16_000
DURATION = 15.0
JOIN = 6.20
DELETED = 2.05
PHONE_OFFSET = 0.37  # Phone starts later; not a shared sample-zero timestamp.
MARK = JOIN + 0.10  # Deliberately inaccurate user mark, after the actual join.
URL = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:3000/'
LOCAL_HOSTS = {'localhost', '127.0.0.1', '::1'}


def source_signal(seed):
    """Rich, nonperiodic sound: changing harmonics, chirps, breath and transients."""
    rng = np.random.default_rng(seed)
    t = np.arange(round(DURATION * RATE)) / RATE
    breath = np.convolve(rng.normal(size=t.size), [0.12, 0.25, 0.30, 0.21, 0.12],
                         mode='same')
    syllables = 0.45 + 0.28 * np.sin(2 * np.pi * 2.13 * t + .6) ** 2
    slow = 0.65 + 0.35 * np.sin(2 * np.pi * .31 * t) ** 2
    f0 = (rng.uniform(110, 165)
          + 32 * np.sin(2 * np.pi * rng.uniform(.35, .65) * t)
          + 17 * np.sin(2 * np.pi * rng.uniform(1.1, 1.6) * t + rng.uniform(0, 6)))
    phase = 2 * np.pi * np.cumsum(f0) / RATE
    harmonics = (np.sin(phase) + .38 * np.sin(2 * phase + .3)
                 + .19 * np.sin(3 * phase + .8))
    chirp = np.sin(2 * np.pi * (rng.uniform(350, 490) * t
                              + rng.uniform(25, 49) * t * t + 3 * np.sin(t * 2.7)))
    sound = slow * syllables * (.13 * harmonics + .055 * chirp + .12 * breath)
    for position in rng.uniform(.4, DURATION - .4, 37):
        start = round(position * RATE)
        n = min(round(.065 * RATE), len(sound) - start)
        pulse = rng.normal(size=n) * np.exp(-np.arange(n) / (RATE * .012))
        sound[start:start + n] += .13 * pulse
    sound *= np.minimum(1, t / .04) * np.minimum(1, (DURATION - t) / .04)
    assert np.max(np.abs(sound)) < .9
    return sound


def phone_proxy(sound, seed):
    """Different microphone gain/filter, small room echoes and independent noise."""
    filtered = np.convolve(sound, [.80, .15, .05], mode='full')[:len(sound)]
    roomy = filtered.copy()
    for delay, gain in ((.023, .08), (.051, .04)):
        shift = round(delay * RATE)
        roomy[shift:] += gain * filtered[:-shift]
    noisy = .72 * roomy + np.random.default_rng(seed).normal(0, .002, len(sound))
    return noisy[round(PHONE_OFFSET * RATE):]


def save_wav(path, samples):
    with wave.open(str(path), 'wb') as stream:
        stream.setparams((1, 2, RATE, len(samples), 'NONE', ''))
        stream.writeframes((np.clip(samples, -1, 1) * 32767).astype('<i2').tobytes())
    return path


def save_m4a(folder, name, samples):
    # Encode the phone's own waveform, never transcode the shortened primary.
    pcm = save_wav(folder / (name + '.wav'), samples)
    target = folder / (name + '.m4a')
    subprocess.run(['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error',
                    '-y', '-i', str(pcm), '-c:a', 'aac', '-b:a', '80k',
                    '-map_metadata', '-1', str(target)], check=True, timeout=30)
    return target


def fixtures(folder):
    clean = source_signal(844)
    first, last = round(JOIN * RATE), round((JOIN + DELETED) * RATE)
    shortened = np.concatenate((clean[:first], clean[last:]))
    return {
        'clean': clean,
        'shortened': shortened,
        'primary': save_wav(folder / 'paused-primary.wav', shortened),
        'whole': save_wav(folder / 'uninterrupted-primary.wav', clean),
        'backup': save_m4a(folder, 'same-event-phone', phone_proxy(clean, 2026)),
        'unrelated': save_m4a(folder, 'unrelated-phone',
                              phone_proxy(source_signal(901), 2027)),
    }


def best_fit(output, reference, start, end, max_lag=.12):
    """Bounded normalized correlation, gain and error; independent of the app.

    Positive lag means the exported passage occurs later than its true timestamp.
    The FFT computes all candidate dots without a slow quadratic correlation.
    """
    a, b = round(start * RATE), round(end * RATE)
    radius = round(max_lag * RATE)
    template = reference[a:b].astype(np.float64)
    template -= template.mean()
    region = output[a - radius:b + radius].astype(np.float64)
    m = len(template)
    assert len(region) == m + 2 * radius, 'Export too short for reference window'
    nfft = 1 << (len(region) + m - 2).bit_length()
    convolution = np.fft.irfft(np.fft.rfft(region, nfft)
                               * np.fft.rfft(template[::-1], nfft), nfft)
    dots = convolution[m - 1:len(region)]
    sums = np.concatenate(([0.], np.cumsum(region)))
    squares = np.concatenate(([0.], np.cumsum(region ** 2)))
    energy = squares[m:] - squares[:-m] - (sums[m:] - sums[:-m]) ** 2 / m
    template_energy = float(np.dot(template, template))
    correlations = dots / np.sqrt(np.maximum(energy * template_energy, 1e-20))
    index = int(np.argmax(correlations))
    observed = region[index:index + m]
    observed = observed - observed.mean()
    gain = float(dots[index] / template_energy)
    residual = float(np.linalg.norm(observed - gain * template)
                     / max(np.linalg.norm(gain * template), 1e-12))
    return ((index - radius) / RATE, float(correlations[index]), gain, residual)


def verify_restored(path, clean, shortened, decoded_primary):
    with wave.open(str(path), 'rb') as stream:
        assert stream.getnchannels() == 1, 'Restored WAV must be mono'
        assert stream.getsampwidth() == 2, 'Restored WAV must be 16-bit PCM'
        assert stream.getframerate() == RATE, 'Restored WAV must be 16 kHz'
        assert stream.getcomptype() == 'NONE'
        output = np.frombuffer(stream.readframes(stream.getnframes()), '<i2').astype(float) / 32767
    duration = len(output) / RATE
    added = (len(output) - len(shortened)) / RATE
    assert abs(added - DELETED) <= .15, f'Wrong recovered duration: added {added:.3f}s'
    assert abs(duration - DURATION) <= .15, f'Wrong total duration: {duration:.3f}s'

    # Use only the actual removed passage, away from crossfades/uncertain edges.
    middle = best_fit(output, clean, JOIN + .30, JOIN + DELETED - .30)
    lag, correlation, gain, residual = middle
    assert abs(lag) <= .10, f'Deleted passage misplaced: {middle}'
    assert correlation >= .78, f'Middle is not the actual deleted passage: {middle}'
    assert .50 <= gain <= 1.45, f'Middle gain unreasonable: {middle}'
    assert residual <= .65, f'Middle differs excessively from true passage: {middle}'

    # Chromium may resample the upload to its hardware rate during decode and
    # back to 16 kHz. The editor's own Original WAV is the correct baseline for
    # a bit-exact non-mutation check; keep using the independent source above
    # to verify the actual *missing* passage, not the app's backup selection.
    inserted = len(output) - len(decoded_primary)
    early, late = round((JOIN - .1) * RATE), round((JOIN + .1) * RATE)
    assert inserted > 0
    assert np.array_equal(output[:early], decoded_primary[:early]), 'Primary head changed'
    assert np.array_equal(output[late+inserted:], decoded_primary[late:]), 'Primary tail changed'
    target = np.concatenate((decoded_primary[:round(JOIN * RATE)],
                             np.zeros(inserted), decoded_primary[round(JOIN * RATE):]))
    tail = best_fit(output, target, 10.0, 14.4)
    tail_lag, tail_corr, tail_gain, tail_error = tail
    assert abs(tail_lag) <= .10, f'Tail timing damaged: {tail}'
    assert tail_corr >= .995, f'Tail replaced or corrupted: {tail}'
    assert .985 <= tail_gain <= 1.015, f'Tail gain changed: {tail}'
    assert tail_error <= .025, f'Tail no longer intact: {tail}'
    assert abs(tail_lag - lag) <= .04, f'Middle/tail timing inconsistent: {middle}, {tail}'
    head = best_fit(output, target, .8, 4.7, max_lag=.025)
    assert abs(head[0]) <= .002 and head[1] >= .995 and abs(head[2] - 1) <= .015, head
    print(f'WAV: +{added:.3f}s; middle lag/corr/gain/error={middle}; tail={tail}')


def run(folder, browser, url=URL):
    parsed = urlparse(url)
    if parsed.scheme not in {'http', 'https'} or parsed.hostname not in LOCAL_HOSTS:
        raise ValueError('Only a local localhost/loopback studio URL is permitted')
    data = fixtures(folder)
    context = browser.new_context(viewport={'width': 390, 'height': 844},
                                  has_touch=True, is_mobile=True, accept_downloads=True)
    # Permit only the local studio origin and browser-local blobs/data. Never
    # follow public URLs or let third-party analytics receive the synthetic files.
    def local_only(route):
        target = urlparse(route.request.url)
        if target.scheme in {'blob', 'data'} or (
                target.scheme in {'http', 'https'} and target.netloc == parsed.netloc):
            route.continue_()
        else:
            route.abort()
    context.route('**/*', local_only)
    page = context.new_page()
    page.set_default_timeout(60_000)
    jump = page.get_by_label('Jump time in seconds', exact=True)
    preview = page.get_by_role('button', name='Preview pause recovery', exact=True)
    marker = page.get_by_role('button', name='Mark jump here', exact=True)
    mode = page.get_by_role('button', name='Recover a recorder pause', exact=True)
    download = page.get_by_role('button', name='Download restored WAV', exact=True).or_(
        page.get_by_role('link', name='Download restored WAV', exact=True))

    def no_download():
        expect(download).not_to_be_visible()

    def open_pair(primary, backup):
        page.goto(url, wait_until='domcontentloaded')
        inputs = page.locator('input[type=file]')
        expect(inputs).to_have_count(2)
        inputs.nth(0).set_input_files(primary)
        page.locator('audio[controls]').first.wait_for(state='attached')
        inputs.nth(1).set_input_files(backup)
        # Home may expose the mode choice directly after upload or after its
        # existing step-2 Continue action; do not require an internal route/class.
        if not mode.is_visible():
            page.get_by_role('button', name=re.compile(r'^Continue\b', re.I)).click()
        expect(mode).to_be_enabled()
        mode.tap()
        expect(jump).to_be_visible()
        expect(jump).to_have_attribute('type', 'number')
        expect(jump).to_have_value('')
        expect(marker).to_be_visible()
        expect(preview).to_be_disabled()
        page.locator('audio[controls]').first.wait_for(state='attached')
        no_download()

    def assert_refusal():
        preview.tap()
        # A refusal must be explicit and accessible, not merely a missing result.
        refusal = page.get_by_role('alert').filter(has_text=re.compile(
            r'cannot|could not|unable|no\b|not\b|uninterrupted|different|unrelated|mismatch|refus', re.I))
        expect(refusal.first).to_be_visible(timeout=60_000)
        no_download()

    try:
        open_pair(data['primary'], data['backup'])
        for invalid in ('0', '0.10', f'{len(data["shortened"]) / RATE - .10:.2f}',
                        f'{len(data["shortened"]) / RATE + 1:.2f}'):
            jump.fill(invalid)
            expect(preview).to_be_disabled()
            no_download()
        jump.fill('')
        expect(preview).to_be_disabled()

        # Exercise playhead marking without assuming a custom player component.
        # Native audio controls are explicitly part of the acceptance contract.
        slider = page.get_by_role('slider', name='Playback position in seconds', exact=True)
        if slider.count() == 1 and slider.is_visible():
            slider.fill(str(MARK))
        else:
            # Set every visible primary-duration player: upload previews may
            # coexist with the editor player, whose DOM ordering is unspecified.
            players = page.locator('audio[controls]')
            page.wait_for_function('''() => [...document.querySelectorAll('audio[controls]')]
                .every(a => a.readyState >= 1)''')
            players.evaluate_all('''(players, settings) => {
                for (const audio of players) {
                    if (audio.readyState >= 1 && Number.isFinite(audio.duration)
                        && Math.abs(audio.duration - settings.duration) < .20) {
                        audio.pause(); audio.currentTime = settings.time;
                        audio.dispatchEvent(new Event('timeupdate'));
                        audio.dispatchEvent(new Event('seeked'));
                    }
                }
            }''', {'time': MARK, 'duration': len(data['shortened']) / RATE})
        marker.tap()
        expect(jump).not_to_have_value('')
        assert abs(float(jump.input_value()) - MARK) <= .025, 'Playhead marker ignored'
        expect(preview).to_be_enabled()
        samples = page.locator('audio[controls]').first.evaluate('''async audio => {
            const data = await (await fetch(audio.currentSrc)).arrayBuffer();
            return Array.from(new Int16Array(data, 44));
        }''')
        decoded_primary = np.asarray(samples, dtype=float) / 32767
        preview.tap()
        expect(download).to_be_visible(timeout=60_000)
        with page.expect_download(timeout=60_000) as event:
            download.tap()
        assert event.value.failure() is None, 'Restored download failed'
        assert event.value.suggested_filename.lower().endswith('.wav')
        verify_restored(event.value.path(), data['clean'], data['shortened'], decoded_primary)

        # Marking an ordinary point in an uninterrupted same-event pair must not
        # fabricate a pause. A completely unrelated backup must also be refused.
        open_pair(data['whole'], data['backup'])
        jump.fill(str(MARK))
        expect(preview).to_be_enabled()
        assert_refusal()
        open_pair(data['primary'], data['unrelated'])
        jump.fill(str(MARK))
        expect(preview).to_be_enabled()
        assert_refusal()
        print('PASS: mobile pause mode, blank/edge validation, playhead marking, '
              'AAC phone recovery, independent passage/tail checks, both refusals')
    finally:
        context.close()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='secondtake-pause-') as temporary, \
            sync_playwright() as playwright:
        executable = shutil.which('chromium') or shutil.which('chromium-browser')
        options = {'executable_path': executable} if executable else {}
        chromium = playwright.chromium.launch(**options)
        try:
            run(Path(temporary), chromium)
        finally:
            chromium.close()
