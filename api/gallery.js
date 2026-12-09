import { send, readState } from './_lib.js';

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
  try {
    const gallery = await readState('gallery.json', []);
    const items = [...gallery].sort(
      (a, b) => new Date(b.completedAt || b.createdAt) - new Date(a.completedAt || a.createdAt)
    );
    return send(res, 200, { items });
  } catch (err) {
    return send(res, 500, { error: 'Could not read the gallery.' });
  }
}
