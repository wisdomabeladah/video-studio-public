import {
  send,
  readJson,
  checkKey,
  newJobId,
  jobPrefix,
  putImmutable,
  listJobBlobs,
  groupBlobs,
  groupStatus,
  verifyFirebaseIdToken,
  bearerToken,
} from './_lib.js';

const MAX_QUEUED = 20;

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  try {
    const body = await readJson(req);
    const prompt = String(body.prompt || '').trim();
    const aspectRatio = body.aspectRatio === '16:9' ? '16:9' : '9:16';
    const language = String(body.language || 'English').slice(0, 60) || 'English';
    const character = String(body.character || '').slice(0, 500);
    // Optional reference image: only a URL in this store's own refs/ folder
    // is trusted (uploaded through POST /api/reference-image just before).
    // Anything else is ignored, never stored, so a job can never make the
    // generation loop fetch an arbitrary third-party URL.
    let referenceImageUrl = null;
    if (typeof body.referenceImageUrl === 'string') {
      try {
        const refUrl = new URL(body.referenceImageUrl.trim());
        if (
          refUrl.protocol === 'https:' &&
          refUrl.hostname.endsWith('.public.blob.vercel-storage.com') &&
          refUrl.pathname.startsWith('/refs/') &&
          /^[A-Za-z0-9][A-Za-z0-9._-]*\.(jpg|jpeg|png|webp)$/.test(refUrl.pathname.slice(6))
        ) {
          referenceImageUrl = refUrl.origin + refUrl.pathname;
        }
      } catch {
        // Ignore an unparsable value; the prompt still goes through imageless.
      }
    }
    if (prompt.length < 3) return send(res, 400, { error: 'Please enter a video prompt.' });
    if (prompt.length > 2000) return send(res, 400, { error: 'Prompt is too long (max 2000 characters).' });

    // Optional Firebase sign-in: a token, when sent, must verify before any
    // identity is stored. Absent token = anonymous job, exactly as before.
    // Present-but-invalid token = 401, and no job is created.
    const idToken = bearerToken(req);
    let identity = null;
    if (idToken) {
      identity = await verifyFirebaseIdToken(idToken);
      if (!identity) {
        return send(res, 401, { error: 'Your sign-in has expired. Please sign in again.' });
      }
    }

    const groups = groupBlobs(await listJobBlobs());
    let waiting = 0;
    for (const g of groups.values()) {
      const s = groupStatus(g);
      if (s === 'queued' || s === 'generating') waiting++;
    }
    if (waiting >= MAX_QUEUED) {
      return send(res, 429, { error: 'The queue is full right now. Please try again shortly.' });
    }

    const now = new Date().toISOString();
    const job = {
      id: newJobId(),
      prompt,
      aspectRatio,
      language,
      character,
      referenceImageUrl,
      status: 'queued',
      videoUrl: null,
      error: null,
      createdAt: now,
      updatedAt: now,
    };
    if (identity) {
      job.userId = identity.uid;
      job.userEmail = identity.email;
    }
    await putImmutable(jobPrefix() + job.id + '/submitted.json', job);
    return send(res, 201, { job });
  } catch (err) {
    return send(res, 500, { error: 'Could not save your prompt. Please try again.' });
  }
}
