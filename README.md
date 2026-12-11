# BUZZ

BUZZ is the public online video generator for the private AI Video Studio (Muse artifact `ai-video-studio`).

Renamed from Gemma Ink on 11 December 2026 to match `buzz.name.ng`. The BUZZ logo image replaces the text wordmark in the header and sign-in card. Backend names are unchanged: Firebase project `gemma-ink`, Vercel project `gemmaink`, Cloudflare Worker `gemma-ink`, R2 bucket `gemma-ink-videos`, and all API paths and job records keep their existing names. The two `index.html` files (Vercel and Cloudflare copies) are kept byte-identical.

## How the loop works

1. A visitor enters a video prompt on the public site (`index.html`). `POST /api/prompts` writes one immutable object, `jobs/<id>/submitted.json`, in Vercel Blob storage.
2. Muse's scheduled worker claims a job with key-protected `POST /api/claim`. The claim object has a fixed pathname and is written with `allowOverwrite:false`, so the Blob API itself rejects a second claimer: exactly one worker owns the job. The worker generates the real video and attaches it to the private studio.
3. The worker uploads the MP4 with the direct Blob upload script (`~/workspace/blob-upload-tool/upload.mjs`, which PUTs the raw bytes with the @vercel/blob SDK using the Blob store token held only in a private file on Muse's system — never in this repository), then marks the job done with key-protected `POST /api/complete` (claimId must match the live claim), which writes one immutable `jobs/<id>/completed.json`. Failures write `jobs/<id>/failed.json` via `POST /api/fail`.
4. The public site polls `GET /api/job?id=…` and lists finished videos from `GET /api/gallery`.

State is derived ONLY from `list()` metadata grouping (which objects exist per job), never from fetching a mutable aggregate file: the old `state/queue.json` / `state/gallery.json` design served stale CDN copies after overwrites and caused a job to be generated twice. All state objects are immutable and written with `cacheControlMaxAge: 0`; overwriting a state file is forbidden. Claims expire after 30 minutes with no terminal record, after which the job may be reclaimed.

## Full-quality guard — uploads must be byte-identical originals

Published videos must be the exact bytes the video generator produced. Workers must NEVER re-encode, transcode, compress, or otherwise alter a generated video before publishing it. The direct Blob upload path (see step 3) bypasses the serverless function payload limit that previously forced a re-encode; the legacy `POST /api/blob-upload` base64 route must not be used for publishing generated videos. Before marking a job complete, the worker must verify the published URL serves `video/mp4` with a Content-Length exactly equal to the local file size in bytes. If an upload or size check fails, the job must be marked failed and reported — never silently publish a degraded copy.

Generation is queued, never instant. No key is stored in this repository: `QUEUE_KEY` is a Vercel project environment variable, and `BLOB_READ_WRITE_TOKEN` is connected from the Vercel Blob store.

## API routes (Vercel serverless functions, plain Node)

- `POST /api/prompts` — public submit; validates prompt/aspect/language.
- `POST /api/claim` — key-protected; atomic exactly-once claim (`{id, claimId, runId}`); 409 if already claimed, 410 if finished.
- `GET /api/queue` — key-protected (`x-queue-key` header or `?key=`); queued jobs, oldest first.
- `GET /api/job?id=` — public job status.
- `GET /api/gallery` — public completed videos (one entry per job id, by construction).
- `GET /api/mine` — the signed-in user's own jobs; requires a valid Firebase ID token.
- `GET /logo.png` — the BUZZ logo image, served by `api/logo.js` (PNG bytes embedded as base64, byte-identical to the cropped logo) via the `vercel.json` rewrite, because the GitHub snapshot push cannot carry binary files.

## Accounts (Firebase Authentication, added 10 Dec 2026)

Visitors may sign in with email/password or Google (Firebase project `gemma-ink`; the web config in `index.html` is public by design). Generating stays open without login. When signed in, the page sends a fresh Firebase ID token (`Authorization: Bearer`) with `POST /api/prompts`; the server verifies the token (RS256 signature against Google's JWKS, audience `gemma-ink`, issuer `https://securetoken.google.com/gemma-ink`, expiry, non-empty uid) before storing `userId`/`userEmail` on the job record, and a present-but-invalid token is rejected with 401. `GET /api/mine` verifies the same token and returns only that user's jobs. Public responses (`/api/gallery`, `/api/job`, `/api/queue`) never include `userId`/`userEmail`. The same implementation ships in the separate Cloudflare Worker copy, and the two `index.html` files are kept byte-identical.

Google sign-in fix (10 Dec 2026): Wisdom completed the Google flow but landed back signed out with no error, because the page used `signInWithRedirect` only and ignored the redirect result, relying solely on `onAuthStateChanged`, and the returning page found no persisted session. The page now tries `signInWithPopup` first (same page, no reload); if the popup cannot open it falls back to `signInWithRedirect` after setting a `sessionStorage` flag, and if the flag is present after the auth state settles with no signed-in user, the overlay opens with a message explaining the browser did not keep the session and advising tapping the Google button again (popup, same page) and, if it still does not stick, checking browser cookie/storage settings or using email sign-in. Wisdom confirmed the original failure happened in Chrome directly on his Android phone, not an in-app browser, so the message does not blame the in-app browser. `getRedirectResult` success is handled explicitly and persistence is set to `browserLocalPersistence`. No real Google sign-in could be proven from the build environment — the first real Google sign-in is still the closing proof.
- `POST /api/blob-upload` — key-protected; base64 MP4 (max 15 MB) → public Blob URL. Retained for small uploads only; workers must not use it for publishing generated videos.
- `POST /api/complete` — key-protected; claim-checked, idempotent completion with the public video URL.
- `POST /api/fail` — key-protected; idempotent failure record; a completed job can never be failed.

## Design

Dark glassmorphism mobile app shell: fixed header, stories-style row, always-visible preview, right-edge glass tool rail, fixed glass bottom nav, discover-style template grid. Style inspiration only — no copied branding, names, stories or content from other apps.
