import {
  send,
  loadGroup,
  groupStatus,
  fetchRecord,
  stripIdentity,
} from './_lib.js';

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
    if (status === 'completed' && group.files['completed.json']) {
      const done = await fetchRecord(group.files['completed.json']);
      return send(res, 200, stripIdentity({ ...job, ...done, status: 'completed' }));
    }
    if (status === 'failed' && group.files['failed.json']) {
      const failed = await fetchRecord(group.files['failed.json']);
      return send(res, 200, stripIdentity({
        ...job,
        status: 'failed',
        error: failed.error || job.error || 'Generation failed.',
        updatedAt: failed.failedAt || job.updatedAt,
      }));
    }
    return send(res, 200, stripIdentity({ ...job, status }));
  } catch (err) {
    return send(res, 500, { error: 'Could not read the job.' });
  }
}
