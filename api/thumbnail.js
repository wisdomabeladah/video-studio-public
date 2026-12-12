import { put } from '@vercel/blob';
import { send, checkKey } from './_lib.js';

// Video preview thumbnails: a small JPEG frame extracted from the
// finished video by the prompt loop, stored under thumbs/<jobId>.jpg.
// The client uses it as the <video> poster. Key-protected like /api/upload.
const MAX_THUMB_BYTES = 512 * 1024;

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  if (!checkKey(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const filename = String((req.query && req.query.filename) || '');
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.jpg$/.test(filename)) {
      return send(res, 400, { error: 'filename must be a safe .jpg name.' });
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    if (bytes.length === 0 || bytes.length > MAX_THUMB_BYTES) {
      return send(res, 400, { error: 'Thumbnail is empty or larger than 512 KB.' });
    }
    if (!(bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)) {
      return send(res, 400, { error: 'Thumbnail must be a JPEG image.' });
    }
    const blob = await put('thumbs/' + filename, bytes, {
      access: 'public',
      addRandomSuffix: false,
      contentType: 'image/jpeg',
      cacheControlMaxAge: 31536000,
    });
    return send(res, 200, { url: blob.url, pathname: 'thumbs/' + filename, size: bytes.length });
  } catch (err) {
    return send(res, 500, { error: 'Could not upload the thumbnail.' });
  }
}
