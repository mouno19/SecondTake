import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  AudioLines,
  Check,
  FileAudio,
  Loader2,
  Mic,
  Square,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { encodeWav } from "../lib/studioEngine";
import "./trackInputs.css";

export type Track = { name: string; samples: Float32Array };
type Slot = "primary" | "backup";
type TrackInputsProps = {
  primary: Track | null;
  backup: Track | null;
  onTrack: (slot: Slot, track: Track | null) => void;
  onBusy: (busy: boolean) => void;
};

const SAMPLE_RATE = 16000;
const MAX_SECONDS = 60;
const MIN_SECONDS = 0.5;
const MAX_BYTES = 25 * 1024 * 1024;
const formatTime = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0")}`;

function errorMessage(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "SecurityError")
      return "Microphone permission was denied. Allow access in your browser, or choose an audio file.";
    if (error.name === "NotFoundError")
      return "No microphone was found. Connect one, or choose an audio file.";
    if (error.name === "NotReadableError")
      return "Your microphone is unavailable or in use. Try again, or choose an audio file.";
    if (error.name === "EncodingError" || error.name === "NotSupportedError")
      return "This audio format could not be read. Try a WAV, MP3, M4A, or another format supported by your browser.";
  }
  return error instanceof Error
    ? error.message
    : "Something went wrong reading the audio. Please try another file.";
}

function TrackCard({
  slot,
  track,
  onTrack,
  setBusy,
}: {
  slot: Slot;
  track: Track | null;
  onTrack: TrackInputsProps["onTrack"];
  setBusy: (slot: Slot, busy: boolean) => void;
}) {
  const primary = slot === "primary";
  const title = primary ? "Primary recording" : "Backup recording";
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const mounted = useRef(false);
  const generation = useRef(0);
  const working = useRef(false);
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const context = useRef<AudioContext | null>(null);
  const interval = useRef<ReturnType<typeof setInterval> | null>(null);
  const deadline = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startTime = useRef(0);
  const callbacks = useRef({ onTrack, setBusy });
  callbacks.current = { onTrack, setBusy };
  const [phase, setPhase] = useState<
    "idle" | "loading" | "permission" | "recording"
  >("idle");
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const [preview, setPreview] = useState("");

  const releaseCapture = useCallback(() => {
    if (interval.current) clearInterval(interval.current);
    if (deadline.current) clearTimeout(deadline.current);
    interval.current = null;
    deadline.current = null;
    stream.current?.getTracks().forEach(t => t.stop());
    stream.current = null;
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current += 1;
      const active = recorder.current;
      if (active) {
        active.onstop = null;
        active.ondataavailable = null;
        active.onerror = null;
        if (active.state !== "inactive") active.stop();
      }
      releaseCapture();
      void context.current?.close().catch(() => {});
      context.current = null;
      if (working.current) callbacks.current.setBusy(slot, false);
      working.current = false;
    };
  }, [releaseCapture, slot]);

  useEffect(() => {
    if (!track) {
      setPreview("");
      return;
    }
    let url = "";
    try {
      const wav = encodeWav(track.samples);
      url = URL.createObjectURL(
        wav instanceof Blob
          ? wav
          : new Blob([wav as BlobPart], { type: "audio/wav" })
      );
      setPreview(url);
    } catch {
      setPreview("");
    }
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [track]);

  const finish = (token: number) => {
    if (!mounted.current || token !== generation.current) return;
    working.current = false;
    setPhase("idle");
    callbacks.current.setBusy(slot, false);
  };

  const begin = (next: "loading" | "permission") => {
    if (working.current) return null;
    const token = ++generation.current;
    working.current = true;
    setError("");
    setPhase(next);
    callbacks.current.setBusy(slot, true);
    return token;
  };

  const decode = async (
    blob: Blob,
    name: string,
    token: number,
    recorded = false
  ) => {
    let audioContext: AudioContext | null = null;
    try {
      if (!blob.size)
        throw new Error("This recording is empty. Please try again.");
      if (blob.size > MAX_BYTES)
        throw new Error(
          "This file is too large. Choose an audio file under 25 MB."
        );
      if (!window.AudioContext || !window.OfflineAudioContext)
        throw new Error(
          "Audio decoding is not supported in this browser. Please try a current version of Chrome, Safari, or Firefox."
        );
      const bytes = await blob.arrayBuffer();
      if (!mounted.current || token !== generation.current) return;
      audioContext = new AudioContext();
      context.current = audioContext;
      const decoded = await audioContext.decodeAudioData(bytes);
      if (!mounted.current || token !== generation.current) return;
      if (decoded.duration < MIN_SECONDS)
        throw new Error(
          "That clip is too short. Add at least half a second of audio."
        );
      if (!recorded && decoded.duration > MAX_SECONDS + 0.001)
        throw new Error(
          "That clip is longer than 60 seconds. Trim it to one minute or less and try again."
        );
      const duration = Math.min(decoded.duration, MAX_SECONDS);
      const mono = audioContext.createBuffer(
        1,
        decoded.length,
        decoded.sampleRate
      );
      const mixed = mono.getChannelData(0);
      for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
        const data = decoded.getChannelData(channel);
        for (let i = 0; i < data.length; i++)
          mixed[i] += data[i] / decoded.numberOfChannels;
      }
      const offline = new OfflineAudioContext(
        1,
        Math.max(1, Math.floor(duration * SAMPLE_RATE)),
        SAMPLE_RATE
      );
      const source = offline.createBufferSource();
      source.buffer = mono;
      source.connect(offline.destination);
      source.start();
      const rendered = await offline.startRendering();
      if (!mounted.current || token !== generation.current) return;
      callbacks.current.onTrack(slot, {
        name,
        samples: new Float32Array(rendered.getChannelData(0)),
      });
    } catch (cause) {
      if (mounted.current && token === generation.current)
        setError(errorMessage(cause));
    } finally {
      if (audioContext) {
        await audioContext.close().catch(() => {});
        if (context.current === audioContext) context.current = null;
      }
      finish(token);
    }
  };

  const chooseFile = (files: FileList | null) => {
    if (!files?.length || working.current) return;
    if (files.length !== 1) {
      setError("Choose one audio file for each recording.");
      return;
    }
    const file = files[0];
    // MIME types are not reliable for local files; decoding is the final format check.
    if (
      file.type &&
      !file.type.startsWith("audio/") &&
      !/\.(wav|wave|mp3|m4a|aac|ogg|oga|opus|flac|aif|aiff|webm|mp4)$/i.test(
        file.name
      )
    ) {
      setError("Choose an audio file, such as WAV, MP3, or M4A.");
      return;
    }
    if (file.size > MAX_BYTES) {
      setError("This file is too large. Choose an audio file under 25 MB.");
      return;
    }
    const token = begin("loading");
    if (token !== null) void decode(file, file.name, token);
  };

  const stopRecording = () => {
    const active = recorder.current;
    if (!active || active.state === "inactive") return;
    setPhase("loading");
    active.stop();
    releaseCapture();
  };

  const cancel = () => {
    generation.current += 1;
    const active = recorder.current;
    if (active) {
      active.onstop = null;
      active.ondataavailable = null;
      active.onerror = null;
      if (active.state !== "inactive") active.stop();
    }
    recorder.current = null;
    releaseCapture();
    working.current = false;
    setPhase("idle");
    callbacks.current.setBusy(slot, false);
  };

  const record = async () => {
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setError(
        "Microphone recording needs a supported browser and a secure connection. You can still choose an audio file."
      );
      return;
    }
    const token = begin("permission");
    if (token === null) return;
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      if (!mounted.current || token !== generation.current) {
        media.getTracks().forEach(t => t.stop());
        return;
      }
      stream.current = media;
      const mime = [
        "audio/webm;codecs=opus",
        "audio/mp4",
        "audio/ogg;codecs=opus",
      ].find(value => MediaRecorder.isTypeSupported(value));
      const active = new MediaRecorder(
        media,
        mime ? { mimeType: mime } : undefined
      );
      recorder.current = active;
      const chunks: Blob[] = [];
      let size = 0;
      active.ondataavailable = event => {
        if (event.data.size) {
          chunks.push(event.data);
          size += event.data.size;
        }
        if (size > MAX_BYTES && active.state !== "inactive") active.stop();
      };
      active.onerror = () => {
        if (mounted.current && token === generation.current) {
          cancel();
          setError("Microphone recording was interrupted. Please try again.");
        }
      };
      active.onstop = () => {
        releaseCapture();
        recorder.current = null;
        if (!mounted.current || token !== generation.current) return;
        setPhase("loading");
        if ((performance.now() - startTime.current) / 1000 < MIN_SECONDS) {
          setError(
            "That recording is too short. Record at least half a second of audio."
          );
          finish(token);
          return;
        }
        void decode(
          new Blob(chunks, { type: active.mimeType }),
          `${primary ? "Primary" : "Backup"} microphone recording.wav`,
          token,
          true
        );
      };
      active.start(250);
      startTime.current = performance.now();
      setSeconds(0);
      setPhase("recording");
      interval.current = setInterval(() => {
        if (mounted.current && token === generation.current)
          setSeconds(
            Math.min(
              MAX_SECONDS,
              (performance.now() - startTime.current) / 1000
            )
          );
      }, 100);
      deadline.current = setTimeout(stopRecording, MAX_SECONDS * 1000);
    } catch (cause) {
      if (mounted.current && token === generation.current) {
        releaseCapture();
        setError(errorMessage(cause));
      }
      finish(token);
    }
  };

  const busy = phase !== "idle";
  return (
    <section
      className={`sti-card sti-card--${slot}`}
      aria-labelledby={`${id}-title`}
      aria-busy={busy}
    >
      <header className="sti-card-header">
        <div className="sti-icon-tile" aria-hidden="true">
          {primary ? (
            <AudioLines size={23} strokeWidth={1.5} />
          ) : (
            <Mic size={23} strokeWidth={1.5} />
          )}
        </div>
        <div className="sti-heading-group">
          <span className="sti-eyebrow">TRACK {primary ? "01" : "02"}</span>
          <h3 id={`${id}-title`}>{title}</h3>
        </div>
        <span className="sti-card-dot" aria-hidden="true" />
      </header>
      <p className="sti-subtitle">
        {primary
          ? "The recording that paused or lost sound."
          : "The other device, which kept recording the same moment."}
      </p>
      <input
        ref={input}
        id={`${id}-file`}
        className="sti-file-input"
        type="file"
        accept="audio/*,.wav,.wave,.mp3,.m4a,.aac,.ogg,.opus,.flac,.aiff,.webm"
        aria-label={`Choose ${title.toLowerCase()} file`}
        disabled={busy}
        onChange={event => {
          chooseFile(event.currentTarget.files);
          event.currentTarget.value = "";
        }}
      />
      <div
        className={`sti-dropzone${dragging ? " sti-dropzone--active" : ""}${track ? " sti-dropzone--filled" : ""}`}
        onDragEnter={event => {
          event.preventDefault();
          if (!busy) {
            dragDepth.current++;
            setDragging(true);
          }
        }}
        onDragOver={event => {
          event.preventDefault();
          event.dataTransfer.dropEffect = busy ? "none" : "copy";
        }}
        onDragLeave={event => {
          event.preventDefault();
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (!dragDepth.current) setDragging(false);
        }}
        onDrop={event => {
          event.preventDefault();
          setDragging(false);
          dragDepth.current = 0;
          chooseFile(event.dataTransfer.files);
        }}
      >
        {phase === "recording" ? (
          <div className="sti-recording">
            <span className="sti-live-dot" aria-hidden="true" />
            <span>Recording locally</span>
            <strong
              className="sti-timer"
              role="timer"
              aria-label="Recording duration"
            >
              {formatTime(seconds)} <small>/ 1:00</small>
            </strong>
            <span className="sti-drop-hint">
              Stops automatically at 60 seconds.
            </span>
          </div>
        ) : phase === "permission" || phase === "loading" ? (
          <div className="sti-zone-content" role="status">
            <Loader2 className="sti-spin" size={26} aria-hidden="true" />
            <strong>
              {phase === "permission"
                ? "Waiting for microphone access…"
                : "Preparing your audio…"}
            </strong>
            <span className="sti-drop-hint">
              Everything stays in your browser.
            </span>
          </div>
        ) : track ? (
          <div className="sti-zone-content">
            <span className="sti-file-mark">
              <FileAudio size={26} aria-hidden="true" />
              <Check size={13} className="sti-check" aria-hidden="true" />
            </span>
            <strong className="sti-filename" title={track.name}>
              {track.name}
            </strong>
            <span className="sti-drop-hint">
              {(track.samples.length / SAMPLE_RATE).toFixed(1)} seconds · 16 kHz
              · mono
            </span>
          </div>
        ) : (
          <div className="sti-zone-content">
            <Upload size={27} strokeWidth={1.5} aria-hidden="true" />
            <strong>Drop an audio file here</strong>
            <span className="sti-drop-hint">or choose a file below</span>
            <span className="sti-format-note">
              WAV, MP3, M4A & more · up to 60 sec · 25 MB max
            </span>
          </div>
        )}
      </div>
      {track && preview && (
        <audio
          className="sti-preview"
          src={preview}
          controls
          preload="metadata"
          aria-label={`Preview ${title.toLowerCase()}`}
        />
      )}
      <div className="sti-actions">
        {phase === "recording" ? (
          <button
            type="button"
            className="sti-button sti-button--accent"
            onClick={stopRecording}
          >
            <Square size={14} fill="currentColor" aria-hidden="true" /> Stop
            recording
          </button>
        ) : (
          <button
            type="button"
            className="sti-button sti-button--accent"
            disabled={busy}
            onClick={() => input.current?.click()}
          >
            <Upload size={15} aria-hidden="true" />{" "}
            {track ? "Replace file" : "Choose file"}
          </button>
        )}
        {phase === "recording" || phase === "permission" ? (
          <button type="button" className="sti-button" onClick={cancel}>
            <X size={15} aria-hidden="true" /> Cancel
          </button>
        ) : (
          <button
            type="button"
            className="sti-button"
            disabled={busy}
            onClick={() => void record()}
          >
            <Mic size={15} aria-hidden="true" /> Record
          </button>
        )}
        {track && (
          <button
            type="button"
            className="sti-remove"
            disabled={busy}
            aria-label={`Remove ${title.toLowerCase()}`}
            title="Remove recording"
            onClick={() => {
              setError("");
              callbacks.current.onTrack(slot, null);
            }}
          >
            <Trash2 size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      {error && (
        <p className="sti-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export default function TrackInputs({
  primary,
  backup,
  onTrack,
  onBusy,
}: TrackInputsProps) {
  const busySlots = useRef(new Set<Slot>());
  const onBusyRef = useRef(onBusy);
  onBusyRef.current = onBusy;
  const setBusy = useCallback((slot: Slot, busy: boolean) => {
    const wasBusy = busySlots.current.size > 0;
    if (busy) busySlots.current.add(slot);
    else busySlots.current.delete(slot);
    const isBusy = busySlots.current.size > 0;
    if (wasBusy !== isBusy) onBusyRef.current(isBusy);
  }, []);
  return (
    <div className="sti-inputs">
      <div className="sti-grid">
        <TrackCard
          slot="primary"
          track={primary}
          onTrack={onTrack}
          setBusy={setBusy}
        />
        <TrackCard
          slot="backup"
          track={backup}
          onTrack={onTrack}
          setBusy={setBusy}
        />
      </div>
      <p className="sti-session-note">
        <span aria-hidden="true">↳</span> Two devices. One moment. Both
        recordings should have been captured <strong>at the same time</strong> —
        not recorded one after the other. Your audio never leaves this browser.
      </p>
    </div>
  );
}
