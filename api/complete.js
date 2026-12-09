import { send, readJson, readState, writeState, checkKey } from './_lib.js';

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  if (!checkKey(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const body = await readJson(req);
    const id = String(body.id || '');
    const videoUrl = String(body.videoUrl || '');
    if (!id || !videoUrl.startsWith('https://')) {
      return send(res, 400, { error: 'id and a public https videoUrl are required.' });
    }
    const queue = await readState('queue.json', []);
    const idx = queue.findIndex((j) => j.id === id);
    if (idx === -1) return send(res, 404, { error: 'Job not found.' });
    const job = {
      ...queue[idx],
      status: 'completed',
      videoUrl,
      studioTakeId: body.studioTakeId != null ? Number(body.studioTakeId) : null,
      completedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    queue.splice(idx, 1);
    await writeState('queue.json', queue);
    const gallery = await readState('gallery.json', []);
    gallery.push(job);
    await writeState('gallery.json', gallery);
    return send(res, 200, { job });
  } catch (err) {
    return send(res, 500, { error: 'Could not complete the job.' });
  }
}
