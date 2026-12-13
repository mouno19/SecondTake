import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  AudioLines,
  BookOpen,
  Check,
  ChevronRight,
  CircleHelp,
  FlaskConical,
  Headphones,
  LockKeyhole,
  Menu,
  Radio,
  SlidersHorizontal,
  Waves,
  X,
} from "lucide-react";
import TrackInputs, { type Track } from "../components/TrackInputs";
import GapEditor from "../components/GapEditor";
import PauseEditor from "../components/PauseEditor";
import { makeExample } from "../lib/studioEngine";

type RepairMode = "gap" | "pause";

const agentUrl =
  "https://asi1.ai/ai/agent1qwze58x6de7hpq5g2yap0490ngy8sdrq0pvt22v0wdy4kylp2w6c7ac03wc";
const steps = [
  { title: "Add recordings", short: "Add audio", icon: AudioLines },
  { title: "Mark the gap", short: "Mark gap", icon: SlidersHorizontal },
  { title: "Review & save", short: "Review", icon: Headphones },
];

// Illustrative two-track view; the actual editor plots decoded recording samples.
function Trace({ backup = false }: { backup?: boolean }) {
  const bars = Array.from({ length: 154 }, (_, i) => {
    const n = backup ? i + 3 : i;
    const e =
      Math.abs(
        Math.sin(n * 0.062 + Math.sin(n * 0.13)) * Math.sin(0.23 * n + 0.38)
      ) *
        0.69 +
      0.1;
    const r = Math.abs(Math.sin(n * 31.756 + 4.18));
    const h =
      !backup && i >= 60 && i <= 83 ? 1.2 : 2 + 31 * e * (0.36 + r * 0.65);
    return (
      <line
        key={i}
        x1={i * 3.3 + 1}
        x2={i * 3.3 + 1}
        y1={21 - h / 2}
        y2={21 + h / 2}
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    );
  });
  return (
    <svg viewBox="0 0 510 42" preserveAspectRatio="none" aria-hidden="true">
      {bars}
    </svg>
  );
}
function SignalPanel() {
  return (
    <div
      className="signal-panel"
      role="img"
      aria-label="Illustration: a one-second gap in the primary track is present in the backup recording."
    >
      <div className="signal-head">
        <span>
          <Activity size={14} /> SIGNAL VIEW
        </span>
        <span className="signal-meta">EXAMPLE / 01</span>
      </div>
      <div className="signal-body">
        <div className="ruler">
          <i>0:00</i>
          <i>0:02</i>
          <i>0:04</i>
          <i>0:06</i>
          <i>0:08</i>
        </div>
        <div className="signal-tracks">
          <div className="signal-selection">
            <span>1.0s GAP</span>
          </div>
          <div className="trace primary-trace">
            <label>PRIMARY</label>
            <Trace />
          </div>
          <div className="trace backup-trace">
            <label>BACKUP</label>
            <Trace backup />
          </div>
        </div>
      </div>
      <div className="signal-foot">
        <span>
          <b /> Primary
        </span>
        <span>
          <b /> Backup
        </span>
        <span className="mono">DUAL TRACK</span>
      </div>
    </div>
  );
}
function Help({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="guide-dialog"
      onCancel={close}
      onClick={e => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="guide-body">
        <div className="guide-top">
          <span className="overline">
            <BookOpen size={15} /> STUDIO GUIDE
          </span>
          <button onClick={close} aria-label="Close guide" className="iconbtn">
            <X size={19} />
          </button>
        </div>
        <h2>Your first repair</h2>
        <ol>
          {[
            [
              "Record once, on two devices",
              "Start both devices before the interview. A clap helps. A second performance of the same words will not match.",
            ],
            [
              "Add two short clips",
              "Choose files or allow microphone access. If recording is blocked in an embedded browser, open the studio in its own tab or choose a file. Each clip must be 60 seconds or less.",
            ],
            [
              "Listen for a gap or a jump",
              "If a stretch is silent or damaged, mark its start and end. If the paused recorder skips straight ahead, choose Recover a recorder pause and mark only the jump. The uninterrupted recording goes in Backup. Keep at least half a second of shared sound on both sides.",
            ],
            [
              "Compare, then save",
              "Listen from just before the repair in both versions. A recovered pause makes the result longer; a repaired gap keeps its length. Download a new 16 kHz mono WAV when you’re happy. The studio supports up to 60 seconds per recording and result.",
            ],
          ].map(([a, b]) => (
            <li key={a}>
              <strong>{a}</strong>
              <p>{b}</p>
            </li>
          ))}
        </ol>
        <div className="guide-note">
          <LockKeyhole size={18} /> Audio stays in this tab. Closing or
          refreshing it clears the session.
        </div>
        <button className="btn btn-dark" onClick={close}>
          Back to studio <ArrowRight size={15} />
        </button>
      </div>
    </dialog>
  );
}
export default function Home() {
  const [primary, setPrimary] = useState<Track | null>(null),
    [backup, setBackup] = useState<Track | null>(null),
    [active, setActive] = useState<1 | 2 | 3>(1),
    [example, setExample] = useState<{ start: number; end: number }>(),
    [mode, setMode] = useState<RepairMode>("gap"),
    [session, setSession] = useState(0),
    [guide, setGuide] = useState(false),
    [busy, setBusy] = useState(false),
    [menu, setMenu] = useState(false),
    [replace, setReplace] = useState<RepairMode | null>(null);
  const work = useRef<HTMLElement>(null),
    confirmDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (replace) confirmDialog.current?.showModal();
  }, [replace]);
  function goWork() {
    requestAnimationFrame(() =>
      work.current?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "instant"
          : "smooth",
        block: "start",
      })
    );
  }
  const changeTrack = useCallback(
    (slot: "primary" | "backup", track: Track | null) => {
      (slot === "primary" ? setPrimary : setBackup)(track);
      setExample(undefined);
      setSession(s => s + 1);
      setActive(1);
    },
    []
  );
  function loadExample(next: RepairMode) {
    const data = makeExample(next);
    setMode(next);
    setPrimary({
      name:
        next === "pause"
          ? "Example · paused recorder.wav"
          : "Example · primary.wav",
      samples: data.primary,
    });
    setBackup({ name: "Example · backup.wav", samples: data.backup });
    setExample({ start: data.start, end: data.end });
    setSession(s => s + 1);
    setActive(2);
    setReplace(null);
    goWork();
  }
  function requestExample(next: RepairMode) {
    if (primary || backup) setReplace(next);
    else loadExample(next);
  }
  function chooseMode(next: RepairMode) {
    if (next === mode) return;
    if (example) {
      loadExample(next);
      return;
    }
    setMode(next);
    setActive(2);
  }
  const changeStage = useCallback((s: 2 | 3) => setActive(s), []);
  const ready = Number(!!primary) + Number(!!backup);
  const openGuide = () => {
    setMenu(false);
    setGuide(true);
  };
  return (
    <div className="st-shell">
      <a className="skiplink" href="#workspace">
        Skip to workspace
      </a>
      <header className="mast">
        <div className="frame mast-inner">
          <a href="#top" className="brand" aria-label="Second Take home">
            <img src="/second-take.svg" alt="" />
            Second Take<span className="brand-period">.</span>
          </a>
          <nav className="desktop-nav" aria-label="Main navigation">
            <a className="current" href="#workspace">
              <AudioLines size={16} />
              Studio
            </a>
            <button onClick={openGuide}>
              <BookOpen size={15} />
              Quick guide
            </button>
          </nav>
          <a
            className="agent-link"
            href={agentUrl}
            rel="noreferrer"
            target="_blank"
          >
            ASI:One agent <ArrowUpRight size={15} />
          </a>
          <button
            aria-expanded={menu}
            aria-label="Toggle navigation"
            onClick={() => setMenu(!menu)}
            className="nav-toggle iconbtn"
          >
            {menu ? <X /> : <Menu />}
          </button>
        </div>
        {menu && (
          <nav className="mobilemenu">
            <button onClick={openGuide}>Quick guide</button>
            <a href={agentUrl} target="_blank" rel="noreferrer">
              ASI:One agent ↗
            </a>
          </nav>
        )}
      </header>
      <main className="frame" id="top">
        <div className="hero">
          <div className="hero-copy">
            <div className="overline">
              <span className="orange-line" /> AUDIO WORKSPACE
            </div>
            <h1>
              Audio repair studio<span>.</span>
            </h1>
            <p>
              Fill a silent gap or bring back the seconds a paused recorder
              skipped. Real backup audio, never generated speech.
            </p>
            <div className="example-actions">
              <button
                disabled={busy}
                className="btn btn-example"
                onClick={() => requestExample("gap")}
              >
                <FlaskConical size={16} />
                Try an example <ArrowRight size={16} />
              </button>
              <button
                className="example-pause"
                disabled={busy}
                onClick={() => requestExample("pause")}
              >
                Try a paused recording <ArrowRight size={14} />
              </button>
            </div>
          </div>
          <SignalPanel />
        </div>
        <section
          ref={work}
          className="workspace"
          id="workspace"
          aria-label="Repair workspace"
        >
          <div className="step-rail">
            {steps.map(({ title, short, icon: Icon }, i) => (
              <div
                className={
                  "rail-item " +
                  (i + 1 === active
                    ? "selected"
                    : i + 1 < active
                      ? "complete"
                      : "")
                }
                key={title}
              >
                <span className="step-count">
                  {i + 1 < active ? (
                    <Check size={14} />
                  ) : (
                    String(i + 1).padStart(2, "0")
                  )}
                </span>
                <span className="rail-long">
                  {i === 1 && mode === "pause" ? "Mark the jump" : title}
                </span>
                <span className="rail-short">
                  {i === 1 && mode === "pause" ? "Mark jump" : short}
                </span>
                {i < 2 && <ChevronRight size={15} className="rail-sep" />}
              </div>
            ))}
          </div>
          {active === 1 ? (
            <>
              <div className="workspace-title">
                <div>
                  <div className="overline">
                    <span className="orange-line" /> STEP 01 / 03
                  </div>
                  <h2>Add your recordings</h2>
                  <p>
                    Use two recordings of the same event, captured on different
                    devices.
                  </p>
                </div>
                <div className="slot-counter">
                  <span className={ready === 2 ? "ready-dot" : ""} />
                  {ready} of 2 ready
                </div>
              </div>
              <TrackInputs
                primary={primary}
                backup={backup}
                onTrack={changeTrack}
                onBusy={setBusy}
              />
              <div className="actionstrip">
                <span>
                  <LockKeyhole size={15} /> Audio stays on your device
                </span>
                <button
                  className="btn btn-dark"
                  disabled={ready !== 2 || busy}
                  onClick={() => {
                    setActive(2);
                    goWork();
                  }}
                >
                  Continue to mark gap <ArrowRight size={16} />
                </button>
              </div>
            </>
          ) : (
            primary &&
            backup && (
              <>
                <div className="editor-tools">
                  <button
                    onClick={() => {
                      setActive(1);
                      goWork();
                    }}
                  >
                    ← Back to recordings
                  </button>
                  <span>
                    {example ? "Example session" : "Your session"} · 2 tracks
                  </span>
                </div>
                <section className="repair-choice" aria-label="Repair mode">
                  <div className="overline">
                    WHAT DO YOU HEAR IN THE PRIMARY?
                  </div>
                  <div className="repair-options">
                    <button
                      type="button"
                      aria-label="Replace a damaged section"
                      aria-pressed={mode === "gap"}
                      onClick={() => chooseMode("gap")}
                    >
                      <strong>Replace a damaged section</strong>
                      <span>
                        The time is still there, but the sound is missing or
                        bad.
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label="Recover a recorder pause"
                      aria-pressed={mode === "pause"}
                      onClick={() => chooseMode("pause")}
                    >
                      <strong>Recover a recorder pause</strong>
                      <span>
                        The recording jumps ahead after you press resume.
                      </span>
                    </button>
                  </div>
                </section>
                {mode === "pause" ? (
                  <PauseEditor
                    key={`pause-${session}`}
                    primary={primary}
                    backup={backup}
                    initialJoin={example?.start}
                    onStage={changeStage}
                  />
                ) : (
                  <GapEditor
                    key={session}
                    primary={primary}
                    backup={backup}
                    initialGap={example}
                    onStage={changeStage}
                  />
                )}
              </>
            )
          )}
        </section>
        <aside className="studio-tip">
          <div className="tip-icon">
            <Radio size={21} />
          </div>
          <div>
            <strong>Two devices. One take.</strong>
            <p>
              A backup must capture the same performance. Recording a line again
              later won’t match the original.
            </p>
          </div>
          <button onClick={openGuide} aria-label="Open recording guide">
            <CircleHelp size={19} />
          </button>
        </aside>
      </main>
      <footer className="frame studio-foot">
        <div>
          <Waves size={15} /> Second Take <span>/</span> Audio Repair Studio
        </div>
        <button onClick={openGuide}>
          Studio guide <ArrowUpRight size={13} />
        </button>
      </footer>
      {guide && <Help close={() => setGuide(false)} />}
      {replace && (
        <dialog
          className="guide-dialog small-dialog"
          ref={confirmDialog}
          onCancel={() => setReplace(null)}
        >
          <div className="guide-body">
            <span className="overline">EXAMPLE SESSION</span>
            <h2>Load the example?</h2>
            <p>
              This replaces the tracks in this tab. Your original files will not
              change.
            </p>
            <div className="dialog-actions">
              <button className="btn" onClick={() => setReplace(null)}>
                Keep my tracks
              </button>
              <button
                className="btn btn-dark"
                onClick={() => loadExample(replace)}
              >
                Load example
              </button>
            </div>
          </div>
        </dialog>
      )}
    </div>
  );
}
