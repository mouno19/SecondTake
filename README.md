# Second Take — Audio Repair Studio

Second Take uses an independent recording of the same event to replace a marked dropout. The browser studio supports short clips; it does not synthesize voices or send users’ recordings to a service. Its companion [ASI:One agent](https://asi1.ai/ai/agent1qwze58x6de7hpq5g2yap0490ngy8sdrq0pvt22v0wdy4kylp2w6c7ac03wc) provides an English chat demo and serves as the hackathon entry point.

## Try the studio

1. Choose **Try an example** for a synthetic musical clip, or add primary and backup recordings of the same performance. Up to 60 seconds per track. The browser must be able to decode the file; microphone recording requires permission.
2. Mark the damaged interval, keeping half a second of shared intact sound on both sides.
3. Preview the match, compare Original and Repaired, and download a new mono 16 kHz PCM WAV. The application never overwrites the source files.

Different microphones, reverberation, repeated sounds or clock drift may prevent a reliable match. The application refuses those cases rather than inventing a repair. For a real two-device test, record simultaneously; a later retelling is not a backup. Live hardware and all browser/codec combinations have not been verified.

## Build & checks

Static React, TypeScript and Vite frontend. `pnpm dev:static` starts a local workspace; `pnpm check` checks types; `pnpm exec vitest run --config vitest.studio.config.ts` tests the audio engine; `pnpm build:static` produces `dist/public`. No private credentials, user audio, or saved chat data are needed.

The user's Second Take project is based on the MIT-licensed [Merry Shipmas Fetch agent starter](https://github.com/nerdconf/shipmas-starter/tree/main/fetch-agent). This studio is a separate browser implementation of the project's short-clip, two-anchor matching approach, developed with AI assistance. Its generated musical example is not an interview. Manrope is self-hosted under the SIL Open Font License (see `client/public/fonts/OFL.txt`); UI uses lucide-react icons.
