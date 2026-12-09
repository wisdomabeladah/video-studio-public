import { send, readState } from './_lib.js';

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
  try {
    const url = new URL(req.url, 'http://localhost');
    const id = url.searchParams.get('id');
    if (!id) return send(res, 400, { error: 'Missing job id.' });
    const queue = await readState('queue.json', []);
    const gallery = await readState('gallery.json', []);
    const job =
      queue.find((j) => j.id === id) || gallery.find((j) => j.id === id);
    if (!job) return send(res, 404, { error: 'Job not found.' });
    return send(res, 200, job);
  } catch (err) {
    return send(res, 500, { error: 'Could not read the job.' });
  }
}
