import { put, list } from '@vercel/blob';
import {
  send,
  readJson,
  checkKey,
  loadGroup,
  fetchRecord,
  putImmutable,
} from './_lib.js';

// Segments & continuity helpers — Vercel mirror of the Cloudflare Worker
// routes. Segment videos: segments/<jobId>-seg<N>.mp4. Segment metadata:
// immutable segments/<jobId>/seg-<N>.json. Continuity pack: immutable
// continuity/<jobId>.json + JPEG frames under continuity/<jobId>/.
// Unverified while the Blob store is suspended.

const MAX_SEGMENT_BYTES = 32 * 1024 * 1024;
const MAX_FRAME_BYTES = 512 * 1024;
const MAX_CONTINUITY_BYTES = 64 * 1024;

export function safeJobId(id) {
  return typeof id === 'string' && /^job-[A-Za-z0-9-]+$/.test(id) ? id : null;
}

async function requireLiveClaim(id, claimId) {
  const group = await loadGroup(id);
  if (!group || !group.files['submitted.json']) return { error: 404 };
  if (group.files['completed.json'] || group.files['failed.json']) return { error: 409 };
  const claimBlob = group.files['claim.json'];
  if (!claimBlob) return { error: 409 };
  const claim = await fetchRecord(claimBlob);
  if (claim.claimId !== claimId) return { error: 409 };
  return { group };
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export async function segmentUpload(req, res) {
  if (!checkKey(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const filename = String((req.query && req.query.filename) || '');
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*-seg[1-6]\.mp4$/.test(filename)) {
      return send(res, 400, { error: 'filename must be <jobId>-seg<N>.mp4, N 1-6.' });
    }
    const bytes = await readBody(req);
    if (bytes.length === 0 || bytes.length > MAX_SEGMENT_BYTES) {
      return send(res, 400, { error: 'Segment is empty or larger than 32 MB.' });
    }
    if (bytes.subarray(4, 8).toString('latin1') !== 'ftyp') {
      return send(res, 400, { error: 'Content does not look like an MP4 file.' });
    }
    const blob = await put('segments/' + filename, bytes, {
      access: 'public', addRandomSuffix: false, contentType: 'video/mp4', cacheControlMaxAge: 31536000,
    });
    return send(res, 200, { url: blob.url, pathname: 'segments/' + filename, size: bytes.length });
  } catch {
    return send(res, 500, { error: 'Could not upload the segment.' });
  }
}

export async function segmentMeta(req, res) {
  if (!checkKey(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const body = await readJson(req);
    const id = safeJobId(String(body.id || ''));
    const claimId = String(body.claimId || '');
    const index = Math.round(Number(body.index));
    if (!id || !claimId || !Number.isFinite(index) || index < 1 || index > 6) {
      return send(res, 400, { error: 'id, claimId and index 1-6 are required.' });
    }
    const claimed = await requireLiveClaim(id, claimId);
    if (claimed.error) return send(res, claimed.error, { error: 'Claim does not match the live claim.' });
    const { blobs } = await list({ prefix: 'segments/' + id + '/', limit: 1000 });
    const existingBlob = blobs.find((b) => b.pathname === 'segments/' + id + '/seg-' + index + '.json');
    if (existingBlob) {
      return send(res, 200, { segment: await fetchRecord(existingBlob), duplicate: true });
    }
    const record = {
      jobId: id, index,
      durationSeconds: Number.isFinite(Number(body.durationSeconds)) ? Math.round(Number(body.durationSeconds)) : null,
      width: Number.isFinite(Number(body.width)) ? Math.round(Number(body.width)) : null,
      height: Number.isFinite(Number(body.height)) ? Math.round(Number(body.height)) : null,
      fps: Number.isFinite(Number(body.fps)) ? Number(body.fps) : null,
      action: String(body.action || '').slice(0, 500),
      videoUrl: null,
      recordedAt: new Date().toISOString(),
    };
    const segBlob = blobs.find((b) => b.pathname === 'segments/' + id + '-seg' + index + '.mp4');
    if (segBlob) record.videoUrl = segBlob.url;
    await putImmutable('segments/' + id + '/seg-' + index + '.json', record);
    return send(res, 200, { segment: record });
  } catch {
    return send(res, 500, { error: 'Could not record the segment.' });
  }
}

export async function segmentsList(req, res) {
  if (!checkKey(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const url = new URL(req.url, 'http://localhost');
    const id = safeJobId(url.searchParams.get('id') || '');
    if (!id) return send(res, 400, { error: 'Missing job id.' });
    const { blobs } = await list({ prefix: 'segments/' + id + '/', limit: 1000 });
    const segments = [];
    for (const b of blobs) {
      if (!/^seg-\d+\.json$/.test(b.pathname.slice(('segments/' + id + '/').length))) continue;
      try { segments.push(await fetchRecord(b)); } catch { continue; }
    }
    segments.sort((a, b) => a.index - b.index);
    return send(res, 200, { segments });
  } catch {
    return send(res, 500, { error: 'Could not list segments.' });
  }
}

export async function continuityFrame(req, res) {
  if (!checkKey(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const filename = String((req.query && req.query.filename) || '');
    if (!/^([A-Za-z0-9][A-Za-z0-9._-]*)\/([A-Za-z0-9][A-Za-z0-9._-]*)\.jpg$/.test(filename)) {
      return send(res, 400, { error: 'filename must be <jobId>/<name>.jpg.' });
    }
    const bytes = await readBody(req);
    if (bytes.length === 0 || bytes.length > MAX_FRAME_BYTES) {
      return send(res, 400, { error: 'Frame is empty or larger than 512 KB.' });
    }
    if (!(bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)) {
      return send(res, 400, { error: 'Frame must be a JPEG image.' });
    }
    const blob = await put('continuity/' + filename, bytes, {
      access: 'public', addRandomSuffix: false, contentType: 'image/jpeg', cacheControlMaxAge: 31536000,
    });
    return send(res, 200, { url: blob.url, pathname: 'continuity/' + filename, size: bytes.length });
  } catch {
    return send(res, 500, { error: 'Could not upload the frame.' });
  }
}

export async function continuityPack(req, res) {
  if (req.method === 'GET') {
    try {
      const url = new URL(req.url, 'http://localhost');
      const id = safeJobId(url.searchParams.get('id') || '');
      if (!id) return send(res, 400, { error: 'Missing job id.' });
      const { blobs } = await list({ prefix: 'continuity/' + id + '.json', limit: 1 });
      const blob = blobs.find((b) => b.pathname === 'continuity/' + id + '.json');
      if (!blob) return send(res, 404, { error: 'No continuity pack for this job.' });
      return send(res, 200, await fetchRecord(blob));
    } catch {
      return send(res, 500, { error: 'Could not read the continuity pack.' });
    }
  }
  if (!checkKey(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const body = await readJson(req);
    const record = body.record;
    const id = safeJobId(String(body.jobId || (record && record.jobId) || ''));
    if (!id || !record || typeof record !== 'object') {
      return send(res, 400, { error: 'jobId and a record object are required.' });
    }
    if (body.claimId) {
      const claimed = await requireLiveClaim(id, String(body.claimId));
      if (claimed.error) return send(res, claimed.error, { error: 'Claim does not match the live claim.' });
    }
    const clean = { ...record };
    delete clean.userId;
    delete clean.userEmail;
    clean.jobId = id;
    if (JSON.stringify(clean).length > MAX_CONTINUITY_BYTES) {
      return send(res, 400, { error: 'Continuity record is too large.' });
    }
    const { blobs } = await list({ prefix: 'continuity/' + id + '.json', limit: 1 });
    const existingBlob = blobs.find((b) => b.pathname === 'continuity/' + id + '.json');
    if (existingBlob) return send(res, 200, { continuity: await fetchRecord(existingBlob), duplicate: true });
    await putImmutable('continuity/' + id + '.json', clean);
    return send(res, 200, { continuity: clean });
  } catch {
    return send(res, 500, { error: 'Could not store the continuity pack.' });
  }
}

export async function continuityForJob(id) {
  try {
    const { blobs } = await list({ prefix: 'continuity/' + id + '.json', limit: 1 });
    const blob = blobs.find((b) => b.pathname === 'continuity/' + id + '.json');
    if (!blob) return null;
    return await fetchRecord(blob);
  } catch {
    return null;
  }
}

export async function segmentsDoneForJob(id) {
  try {
    const { blobs } = await list({ prefix: 'segments/' + id + '/', limit: 1000 });
    return blobs.filter((b) => /^seg-\d+\.json$/.test(b.pathname.slice(('segments/' + id + '/').length))).length;
  } catch {
    return 0;
  }
}
