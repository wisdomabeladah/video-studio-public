import { list } from '@vercel/blob';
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
  deleteBlob,
  stripIdentity,
  fetchRecord,
  loadGroup,
} from './_lib.js';

const REF_PREFIX = 'client-refs/';

// Idempotency lookup: a clientRef maps to exactly one job. The index lives
// outside jobs/ so it never affects queue counts, listings, or the gallery.
// Returns the job shaped exactly like /api/job, or null.
async function loadJobByRef(ref) {
  const { blobs } = await list({ prefix: REF_PREFIX + ref + '.json', limit: 1 });
  const blob = blobs.find((b) => b.pathname === REF_PREFIX + ref + '.json');
  if (!blob) return null;
  let idx;
  try { idx = await fetchRecord(blob); } catch { return null; }
  if (!idx || typeof idx.jobId !== 'string') return null;
  const group = await loadGroup(idx.jobId);
  if (!group || !group.files['submitted.json']) return null;
  const status = groupStatus(group);
  const job = await fetchRecord(group.files['submitted.json']);
  if (status === 'completed' && group.files['completed.json']) {
    const done = await fetchRecord(group.files['completed.json']);
    return stripIdentity({ ...job, ...done, status: 'completed' });
  }
  if (status === 'failed' && group.files['failed.json']) {
    const failed = await fetchRecord(group.files['failed.json']);
    return stripIdentity({ ...job, status: 'failed', error: failed.error || job.error || 'Generation failed.', updatedAt: failed.failedAt || job.updatedAt });
  }
  return stripIdentity({ ...job, status });
}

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
    // Optional reference images: only URLs in this store's own refs/ folder
    // are trusted (uploaded through POST /api/reference-image just before).
    // Anything else is ignored, never stored, so a job can never make the
    // generation loop fetch an arbitrary third-party URL. At most 4 images.
    const rawRefs = Array.isArray(body.referenceImageUrls)
      ? body.referenceImageUrls
      : typeof body.referenceImageUrl === 'string'
        ? [body.referenceImageUrl]
        : [];
    const referenceImageUrls = [];
    for (const v of rawRefs.slice(0, 4)) {
      if (typeof v !== 'string') continue;
      try {
        const refUrl = new URL(v.trim());
        if (
          refUrl.protocol === 'https:' &&
          refUrl.hostname.endsWith('.public.blob.vercel-storage.com') &&
          refUrl.pathname.startsWith('/refs/') &&
          /^[A-Za-z0-9][A-Za-z0-9._-]*\.(jpg|jpeg|png|webp)$/.test(refUrl.pathname.slice(6))
        ) {
          referenceImageUrls.push(refUrl.origin + refUrl.pathname);
        }
      } catch {
        // Ignore an unparsable value; the prompt still goes through imageless.
      }
    }
    const referenceImageUrl = referenceImageUrls.length ? referenceImageUrls[0] : null;
    // Requested duration: 10s by default, up to 60s in 10s steps. Each
    // step is one ~10s generated segment; the worker stitches them.
    const VALID_DURATIONS = [10, 20, 30, 40, 50, 60];
    const durationSeconds = VALID_DURATIONS.includes(Number(body.durationSeconds))
      ? Number(body.durationSeconds)
      : 10;
    if (prompt.length < 3) return send(res, 400, { error: 'Please enter a video prompt.' });
    if (prompt.length > 2000) return send(res, 400, { error: 'Prompt is too long (max 2000 characters).' });

    // Extend mode: source clip becomes segment 1; it must be completed.
    let extendsJobId = null;
    let extendsVideoUrl = null;
    if (typeof body.extendsJobId === 'string' && body.extendsJobId.trim()) {
      extendsJobId = body.extendsJobId.trim();
      if (!/^job-[A-Za-z0-9-]+$/.test(extendsJobId)) {
        return send(res, 400, { error: 'That video cannot be extended.' });
      }
      const srcGroup = await loadGroup(extendsJobId);
      if (!srcGroup || !srcGroup.files['completed.json']) {
        return send(res, 400, { error: 'That video is not finished yet, so it cannot be extended.' });
      }
      try {
        const srcDone = await fetchRecord(srcGroup.files['completed.json']);
        extendsVideoUrl = typeof srcDone.videoUrl === 'string' ? srcDone.videoUrl : null;
      } catch {
        return send(res, 400, { error: 'That video cannot be extended.' });
      }
      if (!extendsVideoUrl || !extendsVideoUrl.startsWith('https://')) {
        return send(res, 400, { error: 'That video cannot be extended.' });
      }
    }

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

    // Idempotency: a clientRef lets the client safely retry a submit whose
    // response was lost. The same ref always returns the same job, never a
    // duplicate — checked before the queue-full limit so a retry still
    // resolves when the queue is full.
    const clientRef =
      typeof body.clientRef === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(body.clientRef.trim())
        ? body.clientRef.trim()
        : null;
    if (clientRef) {
      const existing = await loadJobByRef(clientRef);
      if (existing) return send(res, 200, { job: existing, duplicate: true });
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
      referenceImageUrls,
      referenceImageUrl,
      durationSeconds,
      segmentCount: durationSeconds / 10,
      ...(extendsJobId ? { extendsJobId, extendsVideoUrl } : {}),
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
    if (clientRef) {
      try {
        await putImmutable(REF_PREFIX + clientRef + '.json', { jobId: job.id, createdAt: now });
      } catch (err) {
        // A concurrent retry already indexed a job for this ref: return
        // that job and delete the unindexed duplicate record just written.
        const existing = await loadJobByRef(clientRef).catch(() => null);
        try {
          const blobs = await listJobBlobs(job.id);
          const sub = blobs.find((b) => b.pathname === jobPrefix() + job.id + '/submitted.json');
          if (sub) await deleteBlob(sub);
        } catch { /* best effort */ }
        if (existing) return send(res, 200, { job: existing, duplicate: true });
      }
    }
    return send(res, 201, { job });
  } catch (err) {
    return send(res, 500, { error: 'Could not save your prompt. Please try again.' });
  }
}
