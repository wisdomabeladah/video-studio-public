import { put, list } from '@vercel/blob';

const PREFIX = 'state/';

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

export async function readState(name, fallback) {
  const { blobs } = await list({ prefix: PREFIX + name, limit: 1 });
  if (!blobs.length) return fallback;
  const res = await fetch(blobs[0].url, { cache: 'no-store' });
  if (!res.ok) return fallback;
  return await res.json();
}

export async function writeState(name, data) {
  await put(PREFIX + name, JSON.stringify(data), {
    access: 'public',
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'application/json',
    cacheControlMaxAge: 0,
  });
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
