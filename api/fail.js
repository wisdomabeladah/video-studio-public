import {
  send,
  readJson,
  checkKey,
  jobPrefix,
  putImmutable,
  loadGroup,
  fetchRecord,
} from './_lib.js';

// Fail is idempotent: the failed object is written once. A completed job
// can never be failed afterwards.
export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  if (!checkKey(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const body = await readJson(req);
    const id = String(body.id || '');
    const error = String(body.error || 'Generation failed.').slice(0, 300);
    if (!id) return send(res, 400, { error: 'id is required.' });
    const group = await loadGroup(id);
    if (!group || !group.files['submitted.json']) {
      return send(res, 404, { error: 'Job not found.' });
    }
    if (group.files['completed.json']) {
      return send(res, 409, { error: 'Job already completed.' });
    }
    if (group.files['failed.json']) {
      const existing = await fetchRecord(group.files['failed.json']);
      return send(res, 200, { job: { id, status: 'failed', error: existing.error } });
    }
    if (body.claimId && group.files['claim.json']) {
      const claim = await fetchRecord(group.files['claim.json']);
      if (claim.claimId !== String(body.claimId)) {
        return send(res, 409, { error: 'Claim does not match the live claim.' });
      }
    }
    const failed = {
      jobId: id,
      status: 'failed',
      error,
      failedAt: new Date().toISOString(),
    };
    try {
      await putImmutable(jobPrefix() + id + '/failed.json', failed);
    } catch {
      const raced = await loadGroup(id);
      if (raced && raced.files['failed.json']) {
        const existing = await fetchRecord(raced.files['failed.json']);
        return send(res, 200, { job: { id, status: 'failed', error: existing.error } });
      }
      return send(res, 500, { error: 'Could not mark the job failed.' });
    }
    return send(res, 200, { job: failed });
  } catch (err) {
    return send(res, 500, { error: 'Could not mark the job failed.' });
  }
}
