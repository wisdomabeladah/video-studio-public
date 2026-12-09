# Video Studio — Public

Public replica of the private AI Video Studio (Muse artifact `ai-video-studio`).

## How the loop works

1. A visitor enters a video prompt on the public site (`index.html`). `POST /api/prompts` appends the job to `state/queue.json` in Vercel Blob storage.
2. Muse's scheduled worker reads `GET /api/queue` with the shared `QUEUE_KEY`, generates the real video, and attaches it to the private studio.
3. The worker uploads the MP4 with the direct Blob upload script (`~/workspace/blob-upload-tool/upload.mjs`, which PUTs the raw bytes with the @vercel/blob SDK using the Blob store token held only in a private file on Muse's system — never in this repository), then marks the job done with key-protected `POST /api/complete`, which moves it into `state/gallery.json`.

## Full-quality guard — uploads must be byte-identical originals

Published videos must be the exact bytes the video generator produced. Workers must NEVER re-encode, transcode, compress, or otherwise alter a generated video before publishing it. The direct Blob upload path (see step 3) bypasses the serverless function payload limit that previously forced a re-encode; the legacy `POST /api/blob-upload` base64 route must not be used for publishing generated videos. Before marking a job complete, the worker must verify the published URL serves `video/mp4` with a Content-Length exactly equal to the local file size in bytes. If an upload or size check fails, the job must be marked failed and reported — never silently publish a degraded copy.

## Known limitation — stale queue reads

Overwriting `state/queue.json` in place can leave `GET /api/queue` serving a stale cached copy for minutes after a job completes, even though the stored object has changed; `GET /api/gallery` is authoritative for completed jobs. Workers must check the gallery (and their own processed-jobs log) before generating, and must never re-process a job that already appears completed. A durable fix would move queue state to versioned filenames or a different store; it has not been built yet.
4. The public site polls `GET /api/job?id=…` and lists finished videos from `GET /api/gallery`.

Generation is queued, never instant. No key is stored in this repository: `QUEUE_KEY` is a Vercel project environment variable, and `BLOB_READ_WRITE_TOKEN` is connected from the Vercel Blob store.

## API routes (Vercel serverless functions, plain Node)

- `POST /api/prompts` — public submit; validates prompt/aspect/language.
- `GET /api/queue` — key-protected (`x-queue-key` header or `?key=`); queued jobs, oldest first.
- `GET /api/job?id=` — public job status.
- `GET /api/gallery` — public completed videos.
- `POST /api/blob-upload` — key-protected; base64 MP4 (max 15 MB) → public Blob URL.
- `POST /api/complete` — key-protected; marks a job completed with its public video URL.
- `POST /api/fail` — key-protected; marks a job failed so it is not retried.

## Design

Dark glassmorphism mobile app shell: fixed header, stories-style row, always-visible preview, right-edge glass tool rail, fixed glass bottom nav, discover-style template grid. Style inspiration only — no copied branding, names, stories or content from other apps.
