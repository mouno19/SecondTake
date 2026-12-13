import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { RATE, repairGap, encodeWav } from "../lib/studioEngine";
import "./gapEditor.css";

export type GapEditorProps = {
  primary: { name: string; samples: Float32Array };
  backup: { name: string; samples: Float32Array };
  initialGap?: { start: number; end: number };
  onStage: (stage: 2 | 3) => void;
};
type Repair = ReturnType<typeof repairGap>;
const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n));
const clock = (seconds: number) => {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  return `${Math.floor(safe / 60)}:${(safe % 60).toFixed(2).padStart(5, "0")}`;
};

export default function GapEditor({
  primary,
  backup,
  initialGap,
  onStage,
}: GapEditorProps) {
  const id = useId();
  const duration = primary.samples.length / RATE;
  const [startText, setStartText] = useState(
    initialGap ? String(initialGap.start) : ""
  );
  const [endText, setEndText] = useState(
    initialGap ? String(initialGap.end) : ""
  );
  const [mode, setMode] = useState<"start" | "end">("start");
  const [result, setResult] = useState<Repair | null>(null);
  const [source, setSource] = useState<"original" | "repaired">("original");
  const [originalUrl, setOriginalUrl] = useState("");
  const [repairedUrl, setRepairedUrl] = useState("");
  const [error, setError] = useState("");
  const [mediaError, setMediaError] = useState("");
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const audioRef = useRef<HTMLAudioElement>(null);
  const playheadRef = useRef(0);
  const resumeRef = useRef(false);
  const callbackRef = useRef(onStage);
  const initialRef = useRef(initialGap);
  const dragRef = useRef<{ x: number; time: number; moved: boolean } | null>(
    null
  );
  const taskRef = useRef(0);
  const downloadUrls = useRef(new Set<string>());
  callbackRef.current = onStage;
  initialRef.current = initialGap;
  const start = startText.trim() ? Number(startText) : NaN;
  const end = endText.trim() ? Number(endText) : NaN;
  const validRange =
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    start >= 0 &&
    end > start &&
    end <= duration;
  const contextReady = validRange && start >= 0.5 && duration - end >= 0.5;
  const selectionGuidance =
    !startText.trim() && !endText.trim()
      ? "No gap selected. Mark the actual start and end; times are not detected automatically."
      : !startText.trim() || !endText.trim()
        ? `Still needed: the gap ${!startText.trim() ? "start" : "end"}. Mark it at playback position or enter its time.`
        : !Number.isFinite(start) || !Number.isFinite(end)
          ? "Enter valid seconds for both markers."
          : start < 0 || end < 0 || start > duration || end > duration
            ? "Keep both markers inside the recording; choose the actual gap."
            : end <= start
              ? "End must be after start. Move the end to where the actual gap finishes."
              : !contextReady
                ? "Need 0.5 seconds of intact audio on each side. For a gap at the recording edge, use a primary with more surrounding audio—not inaccurate marks."
                : "Ready to preview. Check that the marks enclose only the actual gap and the 0.5 seconds on each side are intact.";

  useEffect(() => {
    callbackRef.current(result ? 3 : 2);
  }, [result]);

  useEffect(() => {
    taskRef.current += 1;
    setBusy(false);
    setResult(null);
    setSource("original");
    setError("");
    setStartText(initialRef.current ? String(initialRef.current.start) : "");
    setEndText(initialRef.current ? String(initialRef.current.end) : "");
    setMode("start");
    playheadRef.current = 0;
    resumeRef.current = false;
    setPlayhead(0);
  }, [primary.samples, backup.samples]);

  useEffect(() => {
    let url = "";
    setMediaError("");
    try {
      url = URL.createObjectURL(encodeWav(primary.samples));
      setOriginalUrl(url);
    } catch {
      setOriginalUrl("");
      setMediaError(
        "This audio could not be prepared for playback. Try a shorter recording or reload your files."
      );
    }
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [primary.samples]);

  useEffect(() => {
    if (!result) {
      setRepairedUrl("");
      return;
    }
    let url = "";
    try {
      url = URL.createObjectURL(encodeWav(result.samples));
      setRepairedUrl(url);
    } catch {
      setMediaError(
        "The repaired preview could not be prepared. Adjust the gap and try matching again."
      );
    }
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [result]);

  const activeUrl = source === "repaired" && result ? repairedUrl : originalUrl;
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !activeUrl) return;
    let alive = true;
    const loaded = () => {
      audio.currentTime = clamp(
        playheadRef.current,
        0,
        Number.isFinite(audio.duration) ? audio.duration : duration
      );
      if (resumeRef.current)
        void audio.play().catch(() => {
          if (alive) {
            resumeRef.current = false;
            setPlaying(false);
            setMediaError("Playback was blocked. Press Play to listen.");
          }
        });
    };
    const time = () => {
      playheadRef.current = audio.currentTime;
      setPlayhead(audio.currentTime);
    };
    const play = () => setPlaying(true);
    const pause = () => setPlaying(false);
    const ended = () => {
      resumeRef.current = false;
      setPlaying(false);
    };
    const failed = () => {
      resumeRef.current = false;
      setPlaying(false);
      setMediaError(
        "Audio playback is unavailable in this browser. Try another browser or download the repaired WAV after matching."
      );
    };
    audio.addEventListener("loadedmetadata", loaded);
    audio.addEventListener("timeupdate", time);
    audio.addEventListener("play", play);
    audio.addEventListener("pause", pause);
    audio.addEventListener("ended", ended);
    audio.addEventListener("error", failed);
    audio.src = activeUrl;
    audio.load();
    return () => {
      alive = false;
      audio.removeEventListener("loadedmetadata", loaded);
      audio.removeEventListener("timeupdate", time);
      audio.removeEventListener("play", play);
      audio.removeEventListener("pause", pause);
      audio.removeEventListener("ended", ended);
      audio.removeEventListener("error", failed);
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    };
  }, [activeUrl, duration]);

  useEffect(
    () => () => {
      taskRef.current += 1;
      downloadUrls.current.forEach(url => URL.revokeObjectURL(url));
      downloadUrls.current.clear();
    },
    []
  );

  const waveform = useMemo(() => {
    const samples = primary.samples;
    const columns = Math.min(860, samples.length);
    let path = "";
    for (let i = 0; i < columns; i++) {
      const from = Math.floor((i * samples.length) / columns);
      const to = Math.max(
        from + 1,
        Math.floor(((i + 1) * samples.length) / columns)
      );
      let low = 0,
        high = 0;
      for (let j = from; j < to; j++) {
        const value = Number.isFinite(samples[j]) ? samples[j] : 0;
        low = Math.min(low, value);
        high = Math.max(high, value);
      }
      const x = (((i + 0.5) * 1000) / columns).toFixed(2);
      path += `M${x},${(90 - clamp(high, 0, 1) * 72).toFixed(2)}V${(90 - clamp(low, -1, 0) * 72).toFixed(2)} `;
    }
    return path;
  }, [primary.samples]);

  function invalidate() {
    taskRef.current += 1;
    setBusy(false);
    setError("");
    if (result) {
      resumeRef.current = false;
      audioRef.current?.pause();
      setResult(null);
      setSource("original");
    }
  }
  function stopPlayback() {
    resumeRef.current = false;
    const audio = audioRef.current;
    audio?.pause();
    const position =
      audio && Number.isFinite(audio.currentTime)
        ? clamp(audio.currentTime, 0, duration)
        : playheadRef.current;
    playheadRef.current = position;
    setPlayhead(position);
    setPlaying(false);
    return position;
  }
  function markHere(which: "start" | "end") {
    mark(which, stopPlayback());
    setMode(which === "start" ? "end" : "start");
  }
  function mark(which: "start" | "end", value: number) {
    if (!Number.isFinite(value)) return;
    invalidate();
    (which === "start" ? setStartText : setEndText)(
      clamp(value, 0, duration).toFixed(3)
    );
  }
  function pointerTime(event: PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return rect.width > 0
      ? clamp((event.clientX - rect.left) / rect.width, 0, 1) * duration
      : 0;
  }
  function onPointerDown(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0 || busy || !duration) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      x: event.clientX,
      time: pointerTime(event),
      moved: false,
    };
  }
  function onPointerMove(event: PointerEvent<SVGSVGElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    if (Math.abs(event.clientX - drag.x) > 4) drag.moved = true;
    if (drag.moved) {
      const current = pointerTime(event);
      invalidate();
      setStartText(Math.min(drag.time, current).toFixed(3));
      setEndText(Math.max(drag.time, current).toFixed(3));
    }
  }
  function onPointerUp(event: PointerEvent<SVGSVGElement>) {
    const drag = dragRef.current;
    if (drag && !drag.moved) mark(mode, pointerTime(event));
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  }
  function onWaveKey(event: KeyboardEvent<SVGSVGElement>) {
    if (busy) return;
    const current = mode === "start" ? start : end;
    const step = event.shiftKey ? 1 : 0.1;
    if (
      [
        "ArrowLeft",
        "ArrowDown",
        "ArrowRight",
        "ArrowUp",
        "Home",
        "End",
      ].includes(event.key)
    ) {
      event.preventDefault();
      const value =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? duration
            : (Number.isFinite(current) ? current : 0) +
              (["ArrowLeft", "ArrowDown"].includes(event.key) ? -step : step);
      mark(mode, value);
    }
  }
  function seek(value: number) {
    const time = clamp(value, 0, duration);
    playheadRef.current = time;
    setPlayhead(time);
    const audio = audioRef.current;
    if (audio && audio.readyState >= 1) audio.currentTime = time;
  }
  async function togglePlay() {
    const audio = audioRef.current;
    if (!audio || !activeUrl) return;
    if (!audio.paused) {
      resumeRef.current = false;
      audio.pause();
      return;
    }
    if (playheadRef.current >= duration) seek(0);
    resumeRef.current = true;
    setMediaError("");
    try {
      await audio.play();
    } catch {
      resumeRef.current = false;
      setMediaError(
        "Playback could not start. Press Play again or try another browser."
      );
    }
  }
  function switchSource(next: "original" | "repaired") {
    if (next === source) return;
    const audio = audioRef.current;
    if (audio) {
      playheadRef.current = audio.currentTime;
      resumeRef.current = !audio.paused;
    }
    setMediaError("");
    setSource(next);
  }
  async function preview() {
    if (!contextReady) {
      setError(selectionGuidance);
      return;
    }
    const task = ++taskRef.current;
    setBusy(true);
    setError("");
    setMediaError("");
    resumeRef.current = false;
    audioRef.current?.pause();
    // Give the browser a frame to show the matching state before local processing.
    await new Promise<void>(resolve => window.setTimeout(resolve, 30));
    if (task !== taskRef.current) return;
    try {
      // Copies ensure the source arrays remain unchanged, even if the engine mutates its inputs.
      const repaired = repairGap(
        primary.samples.slice(),
        backup.samples.slice(),
        start,
        end
      );
      if (
        !repaired ||
        !repaired.samples?.length ||
        !Number.isFinite(repaired.backupStart) ||
        !Number.isFinite(repaired.backupEnd)
      )
        throw new Error("The backup did not provide a usable match.");
      if (task !== taskRef.current) return;
      playheadRef.current = Math.max(0, start - 0.5);
      setPlayhead(playheadRef.current);
      setResult(repaired);
      setSource("repaired");
    } catch {
      if (task !== taskRef.current) return;
      setResult(null);
      setSource("original");
      setError(
        "No usable match found. Your original is unchanged. Check that the backup captured the same moment and that both tracks have clear sound just before and after your marks. Adjust the actual gap marks or choose another simultaneous backup, then try again."
      );
    } finally {
      if (task === taskRef.current) setBusy(false);
    }
  }
  function download() {
    if (!result) return;
    try {
      const url = URL.createObjectURL(encodeWav(result.samples));
      downloadUrls.current.add(url);
      const link = document.createElement("a");
      link.href = url;
      const base =
        primary.name.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]/g, "-") ||
        "recording";
      link.download = `${base}-repaired.wav`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => {
        URL.revokeObjectURL(url);
        downloadUrls.current.delete(url);
      }, 1000);
    } catch {
      setMediaError(
        "The WAV could not be created. Try matching again or use a shorter recording. Your original file is unchanged."
      );
    }
  }

  const selectionLeft =
    duration && Number.isFinite(start)
      ? clamp((start / duration) * 1000, 0, 1000)
      : 0;
  const selectionRight =
    duration && Number.isFinite(end)
      ? clamp((end / duration) * 1000, 0, 1000)
      : 0;
  return (
    <section className="gap-editor" aria-labelledby={`${id}-heading`}>
      <header className="ge-heading">
        <div>
          <p className="ge-eyebrow">
            STEP {result ? "03 / LISTEN & EXPORT" : "02 / MARK THE GAP"}
          </p>
          <h2 id={`${id}-heading`}>
            {result
              ? "Your repair. Ready to compare."
              : "Keep the take. Fix the gap."}
          </h2>
          <p>
            {result
              ? "Compare at the same playhead, then save a new WAV when you’re happy."
              : "Listen to your primary recording and select only the missing or damaged passage."}
          </p>
        </div>
        <span className="ge-local">
          <span aria-hidden="true">●</span> Local processing
        </span>
      </header>
      <div className="ge-track-bar">
        <div>
          <span className="ge-label">PRIMARY RECORDING</span>
          <strong title={primary.name}>{primary.name}</strong>
        </div>
        <span className="ge-duration">{clock(duration)}</span>
      </div>
      <div className="ge-wave-wrap">
        <div className="ge-wave-top">
          <span>PRIMARY WAVEFORM</span>
          <span>
            {validRange
              ? `${(end - start).toFixed(3)} s selected`
              : !startText && !endText
                ? "No gap selected"
                : "Check gap markers"}
          </span>
        </div>
        <svg
          className="ge-wave"
          viewBox="0 0 1000 180"
          preserveAspectRatio="none"
          role="slider"
          tabIndex={busy ? -1 : 0}
          aria-label={`Gap ${mode} marker in seconds`}
          aria-valuemin={0}
          aria-valuemax={duration}
          aria-valuenow={
            Number.isFinite(mode === "start" ? start : end)
              ? clamp(mode === "start" ? start : end, 0, duration)
              : 0
          }
          aria-valuetext={
            Number.isFinite(mode === "start" ? start : end)
              ? `${mode === "start" ? start : end} seconds`
              : `${mode === "start" ? "Start" : "End"} marker not set`
          }
          aria-describedby={`${id}-wave-help`}
          aria-disabled={busy}
          onKeyDown={onWaveKey}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            dragRef.current = null;
          }}
        >
          <line x1="0" x2="1000" y1="90" y2="90" className="ge-baseline" />
          {validRange && (
            <rect
              x={selectionLeft}
              y="0"
              width={Math.max(0, selectionRight - selectionLeft)}
              height="180"
              className="ge-selection"
            />
          )}
          <path d={waveform} className="ge-wave-path" />
          {Number.isFinite(start) && (
            <line
              x1={selectionLeft}
              x2={selectionLeft}
              y1="0"
              y2="180"
              className="ge-marker"
            />
          )}
          {Number.isFinite(end) && (
            <line
              x1={selectionRight}
              x2={selectionRight}
              y1="0"
              y2="180"
              className="ge-marker"
            />
          )}
          {Number.isFinite(start) && (
            <text
              x={clamp(selectionLeft + 8, 8, 910)}
              y="28"
              className="ge-marker-label"
              aria-hidden="true"
            >
              Start
            </text>
          )}
          {Number.isFinite(end) && (
            <text
              x={clamp(selectionRight + 8, 8, 930)}
              y="166"
              className="ge-marker-label"
              aria-hidden="true"
            >
              End
            </text>
          )}
          <line
            x1={duration ? (playhead / duration) * 1000 : 0}
            x2={duration ? (playhead / duration) * 1000 : 0}
            y1="0"
            y2="180"
            className="ge-playhead"
          />
        </svg>
        <div className="ge-ruler">
          <span>0:00</span>
          <span>{clock(duration / 2)}</span>
          <span>{clock(duration)}</span>
        </div>
      </div>
      <div className="ge-player">
        <audio ref={audioRef} preload="metadata" />
        <button
          type="button"
          className="ge-play"
          onClick={() => void togglePlay()}
          disabled={!activeUrl || busy}
          aria-label={playing ? "Pause audio" : "Play audio"}
        >
          <span aria-hidden="true">{playing ? "Ⅱ" : "▶"}</span>{" "}
          {playing ? "Pause" : "Play"}
        </button>
        <label className="ge-scrub">
          <span className="ge-sr-only">Playback position in seconds</span>
          <input
            type="range"
            min="0"
            max={duration || 1}
            step="0.01"
            value={Math.min(playhead, duration)}
            onChange={event => seek(Number(event.target.value))}
            disabled={!activeUrl || busy}
          />
        </label>
        <output className="ge-time">
          {clock(playhead)} <span>/ {clock(duration)}</span>
        </output>
      </div>
      {result && (
        <div className="ge-comparison">
          <div>
            <span className="ge-label">LISTEN & COMPARE</span>
            <p>Switch versions without losing your place.</p>
          </div>
          <div className="ge-segment" role="group" aria-label="Audio version">
            <button
              type="button"
              aria-pressed={source === "original"}
              onClick={() => switchSource("original")}
            >
              Original
            </button>
            <button
              type="button"
              aria-pressed={source === "repaired"}
              onClick={() => switchSource("repaired")}
              disabled={!repairedUrl}
            >
              Repaired
            </button>
          </div>
        </div>
      )}
      <div className="ge-mark-panel">
        <div className="ge-mark-title">
          <h3>{result ? "Fine-tune the gap" : "Mark your gap"}</h3>
          <div
            className="ge-segment"
            role="group"
            aria-label="Choose which marker a waveform tap sets"
          >
            <button
              type="button"
              aria-pressed={mode === "start"}
              disabled={busy}
              onClick={() => setMode("start")}
            >
              Choose start marker
            </button>
            <button
              type="button"
              aria-pressed={mode === "end"}
              disabled={busy}
              onClick={() => setMode("end")}
            >
              Choose end marker
            </button>
          </div>
        </div>
        <p id={`${id}-wave-help`} className="ge-help">
          Play or scrub to the actual gap: tap Set start here, then Set end here
          at its end. Each pauses at that position. Or choose a marker and tap
          the waveform, drag across the gap, or enter seconds below.
          <span className="ge-sr-only">
            Arrow keys move the chosen marker by 0.1 seconds; Shift plus an
            arrow moves by 1 second.
          </span>
        </p>
        <div
          className="ge-mark-here"
          role="group"
          aria-label="Mark at playback position"
        >
          <button
            type="button"
            className="ge-context-play"
            disabled={!activeUrl || busy || !duration}
            onClick={() => markHere("start")}
          >
            Set start here
          </button>
          <button
            type="button"
            className="ge-context-play"
            disabled={!activeUrl || busy || !duration}
            onClick={() => markHere("end")}
          >
            Set end here
          </button>
          <span>At playback position {clock(playhead)}</span>
        </div>
        <div className="ge-fields">
          <label htmlFor={`${id}-start`}>
            Gap start <span>seconds</span>
            <input
              id={`${id}-start`}
              type="number"
              min="0"
              max={duration}
              step="0.001"
              value={startText}
              placeholder="Not set"
              aria-describedby={`${id}-selection-help`}
              aria-invalid={
                !!startText &&
                (!Number.isFinite(start) || start < 0 || start > duration)
              }
              disabled={busy}
              onChange={event => {
                invalidate();
                setStartText(event.target.value);
              }}
            />
          </label>
          <label htmlFor={`${id}-end`}>
            Gap end <span>seconds</span>
            <input
              id={`${id}-end`}
              type="number"
              min="0"
              max={duration}
              step="0.001"
              value={endText}
              placeholder="Not set"
              aria-describedby={`${id}-selection-help`}
              aria-invalid={
                !!endText &&
                (!Number.isFinite(end) ||
                  end < 0 ||
                  end > duration ||
                  (Number.isFinite(start) && end <= start))
              }
              disabled={busy}
              onChange={event => {
                invalidate();
                setEndText(event.target.value);
              }}
            />
          </label>
          <button
            type="button"
            className="ge-context-play"
            disabled={!validRange || busy || !activeUrl}
            onClick={() => {
              seek(Math.max(0, start - 0.5));
              void togglePlayIfPaused();
            }}
          >
            Listen from context <span aria-hidden="true">↗</span>
          </button>
        </div>
        <p id={`${id}-selection-help`} className="ge-guidance" role="status">
          {selectionGuidance}
        </p>
        <p className="ge-help">
          Backup tip: use a simultaneous recording of the same performance,
          including the missing passage—not a different take.
        </p>
      </div>
      {error && (
        <div className="ge-alert" role="alert">
          <strong>Repair not applied.</strong>
          <p>{error}</p>
        </div>
      )}
      {mediaError && (
        <p className="ge-alert" role="alert">
          {mediaError}
        </p>
      )}
      {result && (
        <div className="ge-success" role="status">
          <span className="ge-check" aria-hidden="true">
            ✓
          </span>
          <div>
            <strong>Repair ready for your review</strong>
            <p>
              Matched backup: <span title={backup.name}>{backup.name}</span> ·{" "}
              {clock(result.backupStart)}–{clock(result.backupEnd)}{" "}
              <span className="ge-backup-seconds">
                ({result.backupStart.toFixed(3)}–{result.backupEnd.toFixed(3)}{" "}
                s)
              </span>
            </p>
            <p>
              Listen for timing and tone before downloading. Adjust either
              marker to re-match.
            </p>
          </div>
        </div>
      )}
      <footer className="ge-footer">
        <p>
          Your files stay on this device.
          <br />
          <strong>The original is never overwritten.</strong>
        </p>
        <div className="ge-actions">
          <button
            type="button"
            className={result ? "ge-secondary" : "ge-primary"}
            onClick={() => void preview()}
            disabled={
              busy || !contextReady || !duration || !backup.samples.length
            }
            aria-describedby={`${id}-selection-help`}
          >
            {busy
              ? "Matching locally…"
              : result
                ? "Re-match gap"
                : "Preview repair"}
          </button>
          {result && (
            <button
              type="button"
              className="ge-primary"
              onClick={download}
              title="Download repaired WAV"
            >
              Download repaired WAV <span aria-hidden="true">↓</span>
            </button>
          )}
        </div>
      </footer>
    </section>
  );

  async function togglePlayIfPaused() {
    if (audioRef.current?.paused) await togglePlay();
  }
}
