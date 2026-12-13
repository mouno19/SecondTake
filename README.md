# Second Take — Audio Repair Studio

Second Take uses an independent recording of the same event to replace a marked dropout or insert seconds a recorder skipped while paused. The browser studio supports short clips; it does not synthesize voices or send users’ recordings to a service. Its companion [ASI:One agent](https://asi1.ai/ai/agent1qwze58x6de7hpq5g2yap0490ngy8sdrq0pvt22v0wdy4kylp2w6c7ac03wc) provides an English chat demo and serves as the hackathon entry point.

## Try the studio

1. Add recordings of the same performance or try a synthetic example. Put the damaged or paused recording in **Primary** and the uninterrupted recording in **Backup**. The browser must be able to decode the files; microphone recording requires permission.
2. For a silent or damaged stretch, choose **Replace a damaged section** and mark its start and end. When speech instead skips forward, choose **Recover a recorder pause** and mark the jump once. The studio checks sound on both sides to find the missing passage; you do not have to time the pause. Both modes require at least half a second of intact surrounding audio on each side.
3. Preview the match, listen to both versions, then download a new mono 16 kHz PCM WAV. A recovered pause adds time; a dropout repair preserves duration. Both source clips and the finished output must be 60 seconds or less. Source files are never overwritten.

Different microphones, reverberation, repeated sounds or clock drift may prevent a reliable match. The application refuses those cases rather than inventing a repair. For a real two-device test, record simultaneously; a later retelling is not a backup. Live hardware and all browser/codec combinations have not been verified.

## Build & checks

Static React, TypeScript and Vite frontend. `pnpm dev:static` starts a local workspace; `pnpm check` checks types; `pnpm exec vitest run --config vitest.studio.config.ts` tests the audio engine; `pnpm build:static` produces `dist/public`. No private credentials, user audio, or saved chat data are needed.

The user's Second Take project is based on the MIT-licensed [Merry Shipmas Fetch agent starter](https://github.com/nerdconf/shipmas-starter/tree/main/fetch-agent). This studio is a separate browser implementation of the project's short-clip, two-anchor matching approach, developed with AI assistance. Its generated musical example is not an interview. Manrope is self-hosted under the SIL Open Font License (see `client/public/fonts/OFL.txt`); UI uses lucide-react icons.
