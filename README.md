# Video Studio — Public

Public replica of the private AI Video Studio (Muse artifact `ai-video-studio`).

## How the loop works

1. A visitor enters a video prompt on the public site (`index.html`). `POST /api/prompts` appends the job to `state/queue.json` in Vercel Blob storage.
2. Muse's scheduled worker reads `GET /api/queue` with the shared `QUEUE_KEY`, generates the real video, and attaches it to the private studio.
3. The worker uploads the MP4 with key-protected `POST /api/blob-upload`, then marks the job done with key-protected `POST /api/complete`, which moves it into `state/gallery.json`.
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
