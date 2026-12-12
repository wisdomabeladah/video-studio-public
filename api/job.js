import {
  send,
  loadGroup,
  groupStatus,
  fetchRecord,
  stripIdentity,
} from './_lib.js';
import { continuityForJob, segmentsDoneForJob } from './_segments.js';

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
  try {
    const url = new URL(req.url, 'http://localhost');
    const id = url.searchParams.get('id');
    if (!id) return send(res, 400, { error: 'Missing job id.' });
    const group = await loadGroup(id);
    if (!group || !group.files['submitted.json']) {
      return send(res, 404, { error: 'Job not found.' });
    }
    const status = groupStatus(group);
    const job = await fetchRecord(group.files['submitted.json']);
    const segmentsDone = await segmentsDoneForJob(id);
    const withProgress = (j) => ({ ...j, segmentsDone, segmentCount: j.segmentCount || (j.durationSeconds ? j.durationSeconds / 10 : 1) });
    if (status === 'completed' && group.files['completed.json']) {
      const done = await fetchRecord(group.files['completed.json']);
      const merged = withProgress(stripIdentity({ ...job, ...done, status: 'completed' }));
      const continuity = await continuityForJob(id);
      if (continuity) merged.continuity = continuity;
      return send(res, 200, merged);
    }
    if (status === 'failed' && group.files['failed.json']) {
      const failed = await fetchRecord(group.files['failed.json']);
      return send(res, 200, withProgress(stripIdentity({
        ...job,
        status: 'failed',
        error: failed.error || job.error || 'Generation failed.',
        updatedAt: failed.failedAt || job.updatedAt,
      })));
    }
    return send(res, 200, withProgress(stripIdentity({ ...job, status })));
  } catch (err) {
    return send(res, 500, { error: 'Could not read the job.' });
  }
}
