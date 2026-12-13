import { useEffect, useId, useMemo, useRef, useState } from "react";
import { RATE, encodeWav, recoverPause } from "../lib/studioEngine";
import "./pauseEditor.css";

export type PauseEditorProps = {
  primary: { name: string; samples: Float32Array };
  backup: { name: string; samples: Float32Array };
  initialJoin?: number;
  onStage: (stage: 2 | 3) => void;
};
type Recovery = ReturnType<typeof recoverPause>;
type Preview = {
  recovery: Recovery;
  url: string;
  primarySamples: Float32Array;
  backupSamples: Float32Array;
  primaryName: string;
  backupName: string;
  marker: string;
};
const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value));
const clock = (seconds: number) => {
  const value = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  return `${Math.floor(value / 60)}:${(value % 60).toFixed(2).padStart(5, "0")}`;
};

function Waveform({
  samples,
  marker,
  restored = false,
}: {
  samples: Float32Array;
  marker: number;
  restored?: boolean;
}) {
  const path = useMemo(() => {
    const columns = Math.min(700, samples.length);
    let trace = "";
    for (let i = 0; i < columns; i++) {
      const from = Math.floor((i * samples.length) / columns);
      const to = Math.max(
        from + 1,
        Math.floor(((i + 1) * samples.length) / columns)
      );
      let peak = 0;
      for (let j = from; j < to; j++) {
        if (Number.isFinite(samples[j]))
          peak = Math.max(peak, Math.abs(samples[j]));
      }
      const height = Math.min(1, peak) * 48;
      const x = (((i + 0.5) * 1000) / columns).toFixed(2);
      trace += `M${x},${(55 - height).toFixed(2)}V${(55 + height).toFixed(2)} `;
    }
    return trace;
  }, [samples]);
  const duration = samples.length / RATE;
  const x = duration ? clamp(marker / duration, 1) * 1000 : 0;
  return (
    <div
      className={`pe-wave ${restored ? "pe-wave-restored" : ""}`}
      aria-hidden="true"
    >
      <svg viewBox="0 0 1000 110" preserveAspectRatio="none">
        <line x1="0" x2="1000" y1="55" y2="55" className="pe-baseline" />
        <path d={path} className="pe-trace" />
        {Number.isFinite(marker) && (
          <line x1={x} x2={x} y1="0" y2="110" className="pe-marker" />
        )}
      </svg>
      <div className="pe-ruler">
        <span>0:00</span>
        <span>{clock(duration / 2)}</span>
        <span>{clock(duration)}</span>
      </div>
    </div>
  );
}

export default function PauseEditor({
  primary,
  backup,
  initialJoin,
  onStage,
}: PauseEditorProps) {
  const id = useId();
  const duration = primary.samples.length / RATE;
  const [joinText, setJoinText] = useState(
    initialJoin === undefined ? "" : String(initialJoin)
  );
  const [preview, setPreview] = useState<Preview | null>(null);
  const [originalUrl, setOriginalUrl] = useState("");
  const [error, setError] = useState("");
  const [mediaError, setMediaError] = useState("");
  const [busy, setBusy] = useState(false);
  const originalRef = useRef<HTMLAudioElement>(null);
  const restoredRef = useRef<HTMLAudioElement>(null);
  const taskRef = useRef(0);
  const playTaskRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resultUrlRef = useRef("");
  const callbackRef = useRef(onStage);
  callbackRef.current = onStage;
  const join = joinText.trim() ? Number(joinText) : NaN;
  // A track or marker change must never expose an old download, even for one render.
  const active =
    preview &&
    preview.primarySamples === primary.samples &&
    preview.backupSamples === backup.samples &&
    preview.primaryName === primary.name &&
    preview.backupName === backup.name &&
    preview.marker === joinText
      ? preview
      : null;
  const result = active?.recovery;
  const validJoin =
    Number.isFinite(join) && join >= 0.5 && join <= duration - 0.5;
  const guidance = !joinText.trim()
    ? "No jump marked. Listen to the Primary, seek to the approximate jump, then mark it or enter one time."
    : !Number.isFinite(join)
      ? "Enter a valid jump time in seconds."
      : !validJoin
        ? "Leave at least 0.5 seconds of intact sound before and after the jump. Use a clip with more surrounding audio rather than moving the marker away from the actual jump."
        : "Ready to match. Only one approximate jump is needed; the backup must contain clear shared sound on both sides.";

  function stopBoth() {
    playTaskRef.current += 1;
    originalRef.current?.pause();
    restoredRef.current?.pause();
  }
  function invalidate() {
    taskRef.current += 1;
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
    stopBoth();
    setBusy(false);
    setPreview(null);
    setError("");
    setMediaError("");
  }

  useEffect(() => {
    callbackRef.current(active ? 3 : 2);
  }, [active]);

  useEffect(() => {
    invalidate();
    setJoinText(initialJoin === undefined ? "" : String(initialJoin));
  }, [primary.samples, primary.name, backup.samples, backup.name, initialJoin]);

  useEffect(() => {
    let url = "";
    try {
      url = URL.createObjectURL(encodeWav(primary.samples));
      setOriginalUrl(url);
    } catch {
      setOriginalUrl("");
      setMediaError(
        "The Primary could not be prepared. Reload valid audio or choose a shorter clip."
      );
    }
    const audio = originalRef.current;
    return () => {
      audio?.pause();
      audio?.removeAttribute("src");
      audio?.load();
      if (url) URL.revokeObjectURL(url);
    };
  }, [primary.samples]);

  useEffect(() => {
    const url = preview?.url ?? "";
    resultUrlRef.current = url;
    const audio = restoredRef.current;
    return () => {
      audio?.pause();
      audio?.removeAttribute("src");
      audio?.load();
      if (url) URL.revokeObjectURL(url);
      if (resultUrlRef.current === url) resultUrlRef.current = "";
    };
  }, [preview]);

  useEffect(
    () => () => {
      taskRef.current += 1;
      playTaskRef.current += 1;
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      originalRef.current?.pause();
      restoredRef.current?.pause();
    },
    []
  );

  function markHere() {
    const position = originalRef.current?.currentTime ?? 0;
    invalidate();
    setJoinText(
      clamp(Number.isFinite(position) ? position : 0, duration).toFixed(3)
    );
  }

  function nudge(delta: number) {
    if (!Number.isFinite(join)) return;
    invalidate();
    setJoinText(clamp(join + delta, duration).toFixed(3));
  }

  async function replayMark() {
    if (!Number.isFinite(join)) return;
    stopBoth();
    const task = playTaskRef.current;
    const audio = originalRef.current;
    if (!audio) return;
    setMediaError("");
    try {
      audio.currentTime = clamp(join - 0.5, duration);
      await audio.play();
      if (task !== playTaskRef.current) audio.pause();
    } catch {
      if (task === playTaskRef.current)
        setMediaError(
          "Playback could not start. Try the Original player’s Play button."
        );
    }
  }

  function recover() {
    invalidate();
    if (!validJoin) {
      setError(guidance);
      return;
    }
    if (!primary.samples.length || !backup.samples.length) {
      setError(
        "Add a nonempty Primary and an uninterrupted Backup of the same performance, then try again."
      );
      return;
    }
    const task = ++taskRef.current;
    setBusy(true);
    // Let the matching state paint before synchronous local DSP.
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (task !== taskRef.current) return;
      let url = "";
      try {
        const recovery = recoverPause(
          primary.samples.slice(),
          backup.samples.slice(),
          join
        );
        if (
          !recovery ||
          !(recovery.samples instanceof Float32Array) ||
          recovery.samples.length <= primary.samples.length ||
          !Number.isFinite(recovery.join) ||
          recovery.join < 0.5 ||
          recovery.join > duration - 0.5 ||
          !Number.isFinite(recovery.backupStart) ||
          !Number.isFinite(recovery.backupEnd) ||
          recovery.backupStart < 0 ||
          recovery.backupEnd <= recovery.backupStart ||
          recovery.backupEnd > backup.samples.length / RATE
        ) {
          throw new Error(
            "The backup did not provide a usable missing passage."
          );
        }
        url = URL.createObjectURL(encodeWav(recovery.samples));
        if (task !== taskRef.current) {
          URL.revokeObjectURL(url);
          return;
        }
        setPreview({
          recovery,
          url,
          primarySamples: primary.samples,
          backupSamples: backup.samples,
          primaryName: primary.name,
          backupName: backup.name,
          marker: joinText,
        });
      } catch (failure) {
        if (url) URL.revokeObjectURL(url);
        if (task !== taskRef.current) return;
        const reason =
          failure instanceof Error
            ? failure.message
            : "No reliable match was found.";
        setError(`${reason.replace(/\s*Original unchanged\.?$/i, "")} Your original is unchanged.`);
      } finally {
        if (task === taskRef.current) setBusy(false);
      }
    }, 30);
  }

  async function compare(which: "original" | "restored") {
    if (!result) return;
    stopBoth();
    const task = playTaskRef.current;
    const audio =
      which === "original" ? originalRef.current : restoredRef.current;
    if (!audio) return;
    setMediaError("");
    try {
      // Both versions share this lead-in; do not transfer a post-insertion playhead.
      audio.currentTime = Math.max(0, result.join - 0.5);
      await audio.play();
      if (task !== playTaskRef.current) audio.pause();
    } catch {
      if (task === playTaskRef.current)
        setMediaError(
          "Playback could not start. Wait for the player to load and try again, or use its native Play button."
        );
    }
  }
  const downloadName = `${primary.name.replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]/g, "-") || "recording"}-restored.wav`;

  return (
    <section
      className="pause-editor"
      aria-labelledby={`${id}-heading`}
      aria-busy={busy}
    >
      <header className="pe-heading">
        <div>
          <p className="pe-eyebrow">
            STEP {result ? "03 / LISTEN & EXPORT" : "02 / MARK THE JUMP"}
          </p>
          <h2 id={`${id}-heading`}>
            {result
              ? "Your take. Restored for review."
              : "Paused a device? Keep the take."}
          </h2>
          <p>
            Use the paused device as Primary and the uninterrupted recording as
            Backup. Mark one approximate jump where the Primary resumes.
          </p>
        </div>
        <span className="pe-local">Local processing</span>
      </header>
      <p className="pe-mode-note">
        If the Primary is silent while time keeps running, use the other mode:
        repair a gap, not a pause.
      </p>
      <div className="pe-tracks">
        <div>
          <span className="pe-label">PRIMARY · PAUSED DEVICE</span>
          <strong title={primary.name}>{primary.name}</strong>
        </div>
        <div>
          <span className="pe-label">BACKUP · UNINTERRUPTED</span>
          <strong title={backup.name}>{backup.name}</strong>
          <span className="pe-meta">
            {clock(backup.samples.length / RATE)} duration
          </span>
        </div>
      </div>
      <div className="pe-player-card">
        <div className="pe-player-heading">
          <h3>Original Primary</h3>
          <span>{clock(duration)} duration</span>
        </div>
        <Waveform
          samples={primary.samples}
          marker={result ? result.join : join}
        />
        <audio
          ref={originalRef}
          src={originalUrl || undefined}
          controls
          preload="metadata"
          aria-label={`Original Primary: ${primary.name}`}
          onPlay={() => restoredRef.current?.pause()}
          onError={() =>
            setMediaError(
              "The Original player could not load. Reload your Primary or try another browser."
            )
          }
        />
        {result && (
          <button
            type="button"
            className="pe-secondary"
            disabled={!originalUrl || busy}
            onClick={() => void compare("original")}
          >
            Compare original from shared lead-in
          </button>
        )}
      </div>
      <form
        onSubmit={event => {
          event.preventDefault();
          recover();
        }}
        noValidate
      >
        <div className="pe-mark-panel">
          <h3>{result ? "Fine-tune the jump" : "Mark one jump"}</h3>
          <p id={`${id}-mark-help`}>
            Play and seek in the Original Primary above. “Mark jump here” pauses
            it and captures its current position. No pause length or second
            marker is needed.
          </p>
          <div className="pe-fields">
            <button
              type="button"
              className="pe-secondary"
              disabled={!originalUrl || busy}
              onClick={markHere}
            >
              Mark jump here
            </button>
            <label htmlFor={`${id}-join`}>
              Jump time in seconds
              <input
                id={`${id}-join`}
                type="number"
                min="0.5"
                max={Math.max(0.5, duration - 0.5)}
                step="0.001"
                value={joinText}
                placeholder="Not marked"
                aria-describedby={`${id}-guidance ${id}-mark-help`}
                aria-invalid={!!joinText.trim() && !validJoin}
                disabled={busy}
                onChange={event => {
                  invalidate();
                  setJoinText(event.target.value);
                }}
              />
            </label>
          </div>
          <div
            className="pe-adjust"
            role="group"
            aria-label="Adjust or replay the jump mark"
          >
            <button
              type="button"
              className="pe-secondary"
              disabled={!Number.isFinite(join) || busy}
              onClick={() => nudge(-0.1)}
            >
              Move mark −0.1 s
            </button>
            <button
              type="button"
              className="pe-secondary"
              disabled={!Number.isFinite(join) || busy}
              onClick={() => nudge(0.1)}
            >
              Move mark +0.1 s
            </button>
            <button
              type="button"
              className="pe-secondary"
              disabled={!Number.isFinite(join) || !originalUrl || busy}
              onClick={() => void replayMark()}
            >
              Replay near mark
            </button>
          </div>
          <p className="pe-guidance" id={`${id}-guidance`} role="status">
            {guidance}
          </p>
        </div>
        {error && (
          <div className="pe-alert" role="alert">
            <strong>Recovery not applied.</strong>
            <p>{error}</p>
          </div>
        )}
        {mediaError && (
          <p className="pe-alert" role="alert">
            {mediaError}
          </p>
        )}
        {result && active && (
          <>
            <div className="pe-success" role="status">
              <h3>Recovery ready for your review</h3>
              <dl>
                <div>
                  <dt>Inserted duration</dt>
                  <dd>
                    {(
                      (result.samples.length - primary.samples.length) /
                      RATE
                    ).toFixed(3)}{" "}
                    s
                  </dd>
                </div>
                <div>
                  <dt>Actual join in Primary</dt>
                  <dd>{result.join.toFixed(3)} s</dd>
                </div>
                <div>
                  <dt>Backup source interval</dt>
                  <dd>
                    {result.backupStart.toFixed(3)}–
                    {result.backupEnd.toFixed(3)} s
                  </dd>
                </div>
              </dl>
              <p>
                Real audio from {backup.name}. Compare both versions from the
                same 0.5-second lead-in before the actual join. Only one player
                plays at a time; listen through the inserted passage before
                saving.
              </p>
            </div>
            <div className="pe-player-card pe-restored-card">
              <div className="pe-player-heading">
                <h3>Restored Primary</h3>
                <span>{clock(result.samples.length / RATE)} duration</span>
              </div>
              <Waveform
                samples={result.samples}
                marker={result.join}
                restored
              />
              <audio
                ref={restoredRef}
                src={active.url}
                controls
                preload="metadata"
                aria-label={`Restored Primary: ${primary.name}`}
                onPlay={() => originalRef.current?.pause()}
                onError={() =>
                  setMediaError(
                    "The Restored player could not load. Try another browser or download the restored WAV to review it."
                  )
                }
              />
              <button
                type="button"
                className="pe-secondary"
                disabled={busy}
                onClick={() => void compare("restored")}
              >
                Compare restored from shared lead-in
              </button>
            </div>
          </>
        )}
        <footer className="pe-footer">
          <p>
            Your files stay on this device.
            <br />
            <strong>The original is never overwritten.</strong>
          </p>
          <div className="pe-actions">
            <button
              type="submit"
              className={result ? "pe-secondary" : "pe-primary"}
              disabled={busy || !validJoin || !backup.samples.length}
              aria-describedby={`${id}-guidance`}
            >
              Preview pause recovery
            </button>
            {active && (
              <a
                className="pe-primary"
                href={active.url}
                download={downloadName}
              >
                Download restored WAV
              </a>
            )}
          </div>
          {busy && <p role="status">Matching shared sound locally…</p>}
        </footer>
      </form>
    </section>
  );
}
