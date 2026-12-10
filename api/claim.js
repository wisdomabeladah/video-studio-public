import {
  send,
  readJson,
  checkKey,
  jobPrefix,
  putImmutable,
  loadGroup,
  groupStatus,
  fetchRecord,
  deleteBlob,
  CLAIM_TTL_MS,
} from './_lib.js';

// POST /api/claim {id, claimId, runId} — atomic, exactly-once claim.
// The claim object has a FIXED pathname and is written with
// allowOverwrite:false, so the Blob API itself rejects a second claimer.
// A stale claim (>=30 min, no terminal record) may be reclaimed: the old
// claim object is deleted first, then the new claim is written, then the
// winner re-reads to confirm it owns the claim before generating.
export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  if (!checkKey(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const body = await readJson(req);
    const id = String(body.id || '');
    const claimId = String(body.claimId || '');
    const runId = String(body.runId || '');
    if (!id || !claimId) return send(res, 400, { error: 'id and claimId are required.' });

    let group = await loadGroup(id);
    if (!group || !group.files['submitted.json']) {
      return send(res, 404, { error: 'Job not found.' });
    }
    if (group.files['completed.json'] || group.files['failed.json']) {
      return send(res, 410, { error: 'Job already finished.' });
    }
    const existing = group.files['claim.json'];
    if (existing) {
      const age = Date.now() - new Date(existing.uploadedAt).getTime();
      if (age < CLAIM_TTL_MS) {
        let owner = null;
        try {
          owner = await fetchRecord(existing);
        } catch {
          owner = null;
        }
        return send(res, 409, {
          error: 'Job already claimed.',
          claimId: owner ? owner.claimId : null,
        });
      }
      // Stale claim: remove it so a fresh claim can be written.
      try {
        await deleteBlob(existing);
      } catch {
        // Fall through: the put below will fail if the claim still exists,
        // and the re-list will report the conflict honestly.
      }
      group = await loadGroup(id);
      if (group.files['completed.json'] || group.files['failed.json']) {
        return send(res, 410, { error: 'Job already finished.' });
      }
      if (group.files['claim.json']) {
        return send(res, 409, { error: 'Job already claimed.' });
      }
    }

    const record = {
      claimId,
      runId: runId || null,
      jobId: id,
      claimedAt: new Date().toISOString(),
    };
    try {
      await putImmutable(jobPrefix() + id + '/claim.json', record);
    } catch {
      // Lost the race: re-list and report the winner honestly.
      const raced = await loadGroup(id);
      if (raced && raced.files['claim.json']) {
        return send(res, 409, { error: 'Job already claimed.' });
      }
      return send(res, 500, { error: 'Could not claim the job. Please try again.' });
    }

    // Confirm sole ownership before the worker generates anything.
    const verify = await loadGroup(id);
    const claimBlob = verify && verify.files['claim.json'];
    if (!claimBlob) return send(res, 500, { error: 'Claim could not be verified.' });
    let stored = null;
    try {
      stored = await fetchRecord(claimBlob);
    } catch {
      stored = null;
    }
    if (!stored || stored.claimId !== claimId) {
      return send(res, 409, { error: 'Claim ownership could not be confirmed.' });
    }
    return send(res, 200, { claimed: true, claimId, status: 'generating' });
  } catch (err) {
    return send(res, 500, { error: 'Could not claim the job.' });
  }
}
