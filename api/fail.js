import { send, readJson, readState, writeState, checkKey } from './_lib.js';

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  if (!checkKey(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const body = await readJson(req);
    const id = String(body.id || '');
    const error = String(body.error || 'Generation failed.').slice(0, 300);
    const queue = await readState('queue.json', []);
    const job = queue.find((j) => j.id === id);
    if (!job) return send(res, 404, { error: 'Job not found.' });
    job.status = 'failed';
    job.error = error;
    job.updatedAt = new Date().toISOString();
    await writeState('queue.json', queue);
    return send(res, 200, { job });
  } catch (err) {
    return send(res, 500, { error: 'Could not mark the job failed.' });
  }
}
