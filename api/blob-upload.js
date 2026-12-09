import { put } from '@vercel/blob';
import { send, readJson, checkKey } from './_lib.js';

const MAX_BYTES = 15 * 1024 * 1024;

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  if (!checkKey(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const body = await readJson(req);
    const filename = String(body.filename || '');
    const contentBase64 = String(body.contentBase64 || '');
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.mp4$/.test(filename)) {
      return send(res, 400, { error: 'filename must be a safe .mp4 name.' });
    }
    if (!contentBase64) return send(res, 400, { error: 'contentBase64 is required.' });
    const buffer = Buffer.from(contentBase64, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_BYTES) {
      return send(res, 400, { error: 'Video is empty or larger than 15 MB.' });
    }
    if (buffer.subarray(4, 8).toString('ascii') !== 'ftyp') {
      return send(res, 400, { error: 'Content does not look like an MP4 file.' });
    }
    const blob = await put('videos/' + filename, buffer, {
      access: 'public',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'video/mp4',
      cacheControlMaxAge: 31536000,
    });
    return send(res, 200, { url: blob.url, pathname: blob.pathname, size: buffer.length });
  } catch (err) {
    return send(res, 500, { error: 'Upload failed. Please try again.' });
  }
}
