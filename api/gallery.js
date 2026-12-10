import {
  send,
  listJobBlobs,
  groupBlobs,
  groupStatus,
  fetchRecord,
  stripIdentity,
} from './_lib.js';

// Gallery is derived from list() metadata: one completed.json per job id
// by construction, so duplicates are impossible in the new design.
export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
  try {
    const groups = groupBlobs(await listJobBlobs());
    const items = [];
    for (const g of groups.values()) {
      if (groupStatus(g) !== 'completed') continue;
      try {
        items.push(stripIdentity(await fetchRecord(g.files['completed.json'])));
      } catch {
        continue;
      }
    }
    items.sort(
      (a, b) => new Date(b.completedAt || b.createdAt) - new Date(a.completedAt || a.createdAt)
    );
    return send(res, 200, { items });
  } catch (err) {
    return send(res, 500, { error: 'Could not read the gallery.' });
  }
}
