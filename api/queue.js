import { send, readState, checkKey } from './_lib.js';

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
  if (!checkKey(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const queue = await readState('queue.json', []);
    const jobs = queue
      .filter((j) => j.status === 'queued')
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    return send(res, 200, { jobs });
  } catch (err) {
    return send(res, 500, { error: 'Could not read the queue.' });
  }
}
