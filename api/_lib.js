import { put, list, del } from '@vercel/blob';

// Durable queue design (see README): state is a set of IMMUTABLE per-job
// objects under jobs/<id>/, never an overwritten aggregate file. The Blob CDN
// can serve stale content for an overwritten URL, but it can never serve
// wrong content for an object that was never overwritten, and object
// existence is derived from list() metadata, which proved fresh while
// fetched content was stale. Status is therefore computed from WHICH
// objects exist, never from the content of a mutable file.
//
// Objects per job:
//   submitted.json  - written once at submit (immutable job record)
//   claim.json      - written once by POST /api/claim with
//                     allowOverwrite:false, so the Blob API itself is the
//                     mutex: exactly one claimer wins, the rest get 409.
//   completed.json  - written once by POST /api/complete (claimId must match)
//   failed.json     - written once by POST /api/fail
// Old state/queue.json and state/gallery.json are never read or written by
// this code; they remain only as a historical backup.

export const CLAIM_TTL_MS = 30 * 60 * 1000;

export function jobPrefix() {
  return process.env.JOBS_PREFIX || 'jobs/';
}

export function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, x-queue-key',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(body);
}

export async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  return JSON.parse(text);
}

export function checkKey(req) {
  const key = process.env.QUEUE_KEY;
  if (!key) return false;
  const url = new URL(req.url, 'http://localhost');
  const supplied =
    req.headers['x-queue-key'] || url.searchParams.get('key') || '';
  return supplied === key;
}

export function newJobId() {
  return (
    'job-' +
    Date.now().toString(36) +
    '-' +
    Math.random().toString(36).slice(2, 8)
  );
}

// Fetch an immutable object's JSON with retries. A fetch may 404 briefly
// while a new object propagates, but it can never return a different
// version of the object, so retrying until it parses is safe.
export async function fetchJsonWithRetry(url, attempts = 5) {
  const delays = [250, 600, 1200, 2000, 3000];
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' },
      });
      if (res.ok) return await res.json();
      lastErr = new Error('HTTP ' + res.status);
    } catch (err) {
      lastErr = err;
    }
    if (i < attempts - 1) {
      await new Promise((r) => setTimeout(r, delays[Math.min(i, delays.length - 1)]));
    }
  }
  throw lastErr || new Error('fetch failed');
}

export async function listJobBlobs(id) {
  const prefix = jobPrefix() + (id ? id + '/' : '');
  const { blobs } = await list({ prefix, limit: 1000 });
  return blobs;
}

// Group list() metadata by job id. Status decisions use ONLY this
// metadata (object existence + uploadedAt), never fetched content.
export function groupBlobs(blobs) {
  const prefix = jobPrefix();
  const groups = new Map();
  for (const b of blobs) {
    const rel = b.pathname.startsWith(prefix)
      ? b.pathname.slice(prefix.length)
      : b.pathname;
    const slash = rel.indexOf('/');
    if (slash === -1) continue;
    const id = rel.slice(0, slash);
    const file = rel.slice(slash + 1);
    if (!id || !file) continue;
    if (!groups.has(id)) groups.set(id, { id, files: {} });
    groups.get(id).files[file] = b;
  }
  return groups;
}

export function groupStatus(group, now = Date.now()) {
  if (!group) return 'not-found';
  if (group.files['completed.json']) return 'completed';
  if (group.files['failed.json']) return 'failed';
  const claim = group.files['claim.json'];
  if (claim) {
    const age = now - new Date(claim.uploadedAt).getTime();
    if (age < CLAIM_TTL_MS) return 'generating';
    return 'queued'; // stale claim: reclaimable, never silently re-run
  }
  if (group.files['submitted.json']) return 'queued';
  return 'unknown';
}

// Write an object that must not already exist. allowOverwrite:false makes
// the Blob API reject a second writer, which is the atomicity guarantee
// for claims and completions. Throws on conflict; callers re-list to
// decide whether the conflict is a duplicate they already own.
export async function putImmutable(pathname, data) {
  return put(pathname, JSON.stringify(data), {
    access: 'public',
    addRandomSuffix: false,
    allowOverwrite: false,
    contentType: 'application/json',
    cacheControlMaxAge: 0,
  });
}

export async function fetchRecord(blob) {
  const url = blob.downloadUrl || blob.url;
  return fetchJsonWithRetry(url);
}

export async function loadGroup(id) {
  const blobs = await listJobBlobs(id);
  return groupBlobs(blobs).get(id) || null;
}

export async function deleteBlob(blob) {
  await del(blob.url);
}
