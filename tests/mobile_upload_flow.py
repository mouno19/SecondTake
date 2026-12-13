"""Mobile-width studio smoke test; no private recordings, accounts, or server writes.

With the updated studio running locally, install playwright and numpy in Python;
ffmpeg and chromium must be on PATH. Run: python3 tests/mobile_upload_flow.py
Optionally supply a studio URL as the first argument.
"""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import wave

import numpy as np
from playwright.sync_api import expect, sync_playwright

RATE = 16_000
URL = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:3000/'


def signal(rng):
    # A nonrepeating signal and quiet opening simulate an identifiable middle passage.
    samples = rng.normal(size=RATE * 13)
    envelope = .18 + .07 * np.sin(np.arange(samples.size) / RATE * 4)
    samples = np.convolve(samples, np.ones(6) / 6, mode='same') * envelope
    samples[:RATE] = 0
    return samples


def save_m4a(folder, name, samples):
    pcm = folder / (name + '.wav')
    m4a = folder / (name + '.m4a')
    with wave.open(str(pcm), 'wb') as stream:
        stream.setparams((1, 2, RATE, len(samples), 'NONE', ''))
        stream.writeframes((np.clip(samples, -1, 1) * 32767).astype('<i2').tobytes())
    subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-i', str(pcm),
                    '-c:a', 'aac', '-b:a', '80k', str(m4a)], check=True)
    return m4a


def run(folder, browser):
    rng = np.random.default_rng(844)
    clean = signal(rng)
    damaged = clean.copy()
    damaged[4 * RATE:5 * RATE] = 0
    primary = save_m4a(folder, 'primary', damaged)
    backup = save_m4a(folder, 'simultaneous', clean[RATE // 4:])
    unrelated = save_m4a(folder, 'different-audio', signal(rng))
    page = browser.new_page(viewport={'width': 390, 'height': 844}, has_touch=True,
                            is_mobile=True, accept_downloads=True)
    button = page.get_by_role
    preview = button('button', name='Preview repair')
    download = button('button', name='Download repaired WAV')
    start = page.get_by_label('Gap start seconds', exact=True)
    end = page.get_by_label('Gap end seconds', exact=True)

    def open_pair(second):
        page.goto(URL, wait_until='domcontentloaded')
        inputs = page.locator('input[type=file]')
        inputs.nth(0).set_input_files(primary)
        page.locator('audio[controls]').first.wait_for(state='attached')
        inputs.nth(1).set_input_files(second)
        button('button', name='Continue to mark gap').click()
        expect(start).to_have_value('')
        expect(end).to_have_value('')
        expect(preview).to_be_disabled()

    open_pair(backup)
    end.fill('0.9')
    expect(preview).to_be_disabled()  # Missing one mark
    start.fill('1')
    expect(preview).to_be_disabled()  # Reversed
    start.fill('0.25')
    expect(preview).to_be_disabled()  # Not enough shared audio left of start
    end.fill('')
    scrub = page.get_by_role('slider', name='Playback position in seconds')
    page.wait_for_function("document.querySelector('.ge-player audio')?.readyState >= 1")
    scrub.fill('4')
    button('button', name='Set start here', exact=True).tap()
    assert float(start.input_value()) == 4
    expect(preview).to_be_disabled()
    scrub.fill('5')
    button('button', name='Set end here', exact=True).tap()
    assert float(end.input_value()) == 5
    expect(preview).to_be_enabled()
    preview.tap()
    expect(download).to_be_visible()
    with page.expect_download() as event:
        download.tap()
    with wave.open(str(event.value.path()), 'rb') as stream:
        assert stream.getframerate() == RATE
        assert stream.getnframes() >= 13 * RATE
        stream.setpos(RATE * 4)
        assert np.std(np.frombuffer(stream.readframes(RATE), '<i2')) > 100

    open_pair(unrelated)
    start.fill('4')
    end.fill('5')
    preview.tap()
    expect(page.locator('.ge-alert[role=alert]')).to_be_visible()
    expect(download).to_have_count(0)

    page.goto(URL, wait_until='domcontentloaded')
    button('button', name='Try an example').tap()
    assert (float(start.input_value()), float(end.input_value())) == (3, 4)
    preview.tap()
    expect(download).to_be_visible()
    page.close()
    print('PASS: empty upload defaults, validity, playhead marking, M4A repair/export, refusal, demo')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as playwright:
        chromium = playwright.chromium.launch(executable_path=shutil.which('chromium'))
        try:
            run(Path(tmp), chromium)
        finally:
            chromium.close()
