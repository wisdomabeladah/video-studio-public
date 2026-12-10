import {
  send,
  listJobBlobs,
  groupBlobs,
  groupStatus,
  fetchRecord,
  verifyFirebaseIdToken,
  bearerToken,
} from './_lib.js';

// GET /api/mine — the signed-in user's own jobs, newest first. Requires a
// valid Firebase ID token (401 without one). Only jobs whose submitted
// record carries this uid are returned; other users' jobs never appear.
// Records keep the same shape as /api/job (identity fields included: this
// is the owner's own data).
export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
  try {
    const idToken = bearerToken(req);
    if (!idToken) return send(res, 401, { error: 'Sign in to see your videos.' });
    const identity = await verifyFirebaseIdToken(idToken);
    if (!identity) {
      return send(res, 401, { error: 'Your sign-in has expired. Please sign in again.' });
    }
    const groups = groupBlobs(await listJobBlobs());
    const jobs = [];
    for (const g of groups.values()) {
      const submitted = g.files['submitted.json'];
      if (!submitted) continue;
      let job;
      try {
        job = await fetchRecord(submitted);
      } catch {
        continue;
      }
      if (job.userId !== identity.uid) continue;
      const status = groupStatus(g);
      if (status === 'completed' && g.files['completed.json']) {
        try {
          const done = await fetchRecord(g.files['completed.json']);
          jobs.push({ ...job, ...done, status: 'completed' });
          continue;
        } catch {
          jobs.push({ ...job, status });
          continue;
        }
      }
      if (status === 'failed' && g.files['failed.json']) {
        try {
          const failed = await fetchRecord(g.files['failed.json']);
          jobs.push({
            ...job,
            status: 'failed',
            error: failed.error || job.error || 'Generation failed.',
            updatedAt: failed.failedAt || job.updatedAt,
          });
          continue;
        } catch {
          jobs.push({ ...job, status });
          continue;
        }
      }
      jobs.push({ ...job, status });
    }
    jobs.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return send(res, 200, { jobs });
  } catch (err) {
    return send(res, 500, { error: 'Could not read your videos.' });
  }
}
