import { put } from '@vercel/blob';
import { send } from './_lib.js';

// Reference images for prompts: raw image bytes, magic-byte checked,
// stored under refs/ in the Blob store. The public Blob URL is returned;
// the generation loop downloads it and passes it to the video tool.
// Cap is 4 MiB: Vercel Functions reject larger request bodies outright.
const MAX_REF_BYTES = 4 * 1024 * 1024;

function refImageType(bytes) {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: 'jpg', type: 'image/jpeg' };
  }
  if (
    bytes.length > 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  ) {
    return { ext: 'png', type: 'image/png' };
  }
  if (
    bytes.length > 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return { ext: 'webp', type: 'image/webp' };
  }
  return null;
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    if (bytes.length === 0 || bytes.length > MAX_REF_BYTES) {
      return send(res, 400, { error: 'Image is empty or larger than 4 MB.' });
    }
    const kind = refImageType(bytes);
    if (!kind) {
      return send(res, 400, { error: 'Please upload a JPEG, PNG or WebP image.' });
    }
    const name =
      'ref-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) + '.' + kind.ext;
    const blob = await put('refs/' + name, bytes, {
      access: 'public',
      addRandomSuffix: false,
      contentType: kind.type,
      cacheControlMaxAge: 31536000,
    });
    return send(res, 201, { id: name, url: blob.url, size: bytes.length });
  } catch (err) {
    return send(res, 500, {
      error: 'Image upload is unavailable right now. You can still send your prompt without an image.',
    });
  }
}
