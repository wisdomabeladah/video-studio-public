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
    'Access-Control-Allow-Headers': 'Content-Type, x-queue-key, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(body);
}

// ---- Firebase Authentication (ID-token verification) ----
// Same verification as the Cloudflare Worker: RS256 signature against
// Google's published JWKS for the securetoken service account, audience =
// this Firebase project, issuer = https://securetoken.google.com/<project>,
// expiry, non-empty uid. A uid without a valid token is never trusted.
// The Firebase web config is public by design; no private key is used.
const FIREBASE_PROJECT_ID = 'gemma-ink';
const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const FIREBASE_ISSUER = 'https://securetoken.google.com/gemma-ink';
let firebaseJwksCache = null; // { keys: Map(kid -> JWK), expiresAt: ms }

function base64UrlDecode(str) {
  let s = str.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function base64UrlDecodeJson(str) {
  return JSON.parse(new TextDecoder().decode(base64UrlDecode(str)));
}

async function loadFirebaseJwks(forceRefresh) {
  const now = Date.now();
  if (!forceRefresh && firebaseJwksCache && firebaseJwksCache.expiresAt > now) {
    return firebaseJwksCache.keys;
  }
  const res = await fetch(FIREBASE_JWKS_URL);
  if (!res.ok) throw new Error('JWKS fetch failed');
  const data = await res.json();
  const keys = new Map();
  for (const k of data.keys || []) {
    if (k.kid && k.kty === 'RSA') keys.set(k.kid, k);
  }
  let ttl = 3600 * 1000;
  const m = /max-age=(\d+)/.exec(res.headers.get('Cache-Control') || '');
  if (m) ttl = Math.min(Number(m[1]) * 1000, 24 * 3600 * 1000);
  firebaseJwksCache = { keys, expiresAt: now + ttl };
  return keys;
}

// Returns { uid, email } for a valid token, or null. Never throws for a
// bad token: verification failure is a null, not a 500.
export async function verifyFirebaseIdToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header;
  let payload;
  try {
    header = base64UrlDecodeJson(parts[0]);
    payload = base64UrlDecodeJson(parts[1]);
  } catch {
    return null;
  }
  if (header.alg !== 'RS256') return null;
  let keys;
  try {
    keys = await loadFirebaseJwks(false);
  } catch {
    return null;
  }
  let jwk = keys.get(header.kid);
  if (!jwk) {
    try {
      keys = await loadFirebaseJwks(true);
    } catch {
      return null;
    }
    jwk = keys.get(header.kid);
  }
  if (!jwk) return null;
  let key;
  try {
    key = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
  } catch {
    return null;
  }
  const data = new TextEncoder().encode(parts[0] + '.' + parts[1]);
  const sig = base64UrlDecode(parts[2]);
  let ok = false;
  try {
    ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, data);
  } catch {
    ok = false;
  }
  if (!ok) return null;
  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== FIREBASE_PROJECT_ID) return null;
  if (payload.iss !== FIREBASE_ISSUER) return null;
  if (typeof payload.sub !== 'string' || !payload.sub) return null;
  if (typeof payload.exp !== 'number' || payload.exp <= now - 60) return null;
  if (typeof payload.iat === 'number' && payload.iat > now + 60) return null;
  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : null,
  };
}

// Extract a Bearer token from the request headers, or null when absent.
export function bearerToken(req) {
  const h = req.headers['authorization'] || '';
  const m = /^Bearer\s+(.+)$/i.exec(String(h).trim());
  return m ? m[1] : null;
}

// Job records of signed-in users carry userId/userEmail so /api/mine can
// find them. Those fields must never leak into public responses (gallery,
// job, queue), which anyone can read: strip them from copies.
export function stripIdentity(job) {
  if (!job || typeof job !== 'object') return job;
  const copy = { ...job };
  delete copy.userId;
  delete copy.userEmail;
  return copy;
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
