import {
  send,
  checkKey,
  listJobBlobs,
  groupBlobs,
  groupStatus,
  fetchRecord,
  stripIdentity,
} from './_lib.js';

// Queue is derived from list() metadata grouping, never from a mutable
// aggregate file. A job is queued iff its submitted object exists and it
// has no claim/completed/failed object (or only a stale claim).
export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
  if (!checkKey(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const groups = groupBlobs(await listJobBlobs());
    const jobs = [];
    for (const g of groups.values()) {
      if (groupStatus(g) !== 'queued') continue;
      const submitted = g.files['submitted.json'];
      if (!submitted) continue;
      try {
        const job = await fetchRecord(submitted);
        jobs.push({ ...stripIdentity(job), status: 'queued' });
      } catch {
        // Immutable object not yet readable: skip this read; it will
        // appear on the next poll rather than returning wrong data.
        continue;
      }
    }
    jobs.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    return send(res, 200, { jobs });
  } catch (err) {
    return send(res, 500, { error: 'Could not read the queue.' });
  }
}
