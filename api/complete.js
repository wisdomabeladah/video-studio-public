import {
  send,
  readJson,
  checkKey,
  jobPrefix,
  putImmutable,
  loadGroup,
  fetchRecord,
} from './_lib.js';

// Complete is idempotent and claim-checked: the completed object is
// written once (allowOverwrite:false) and only by the worker whose
// claimId matches the live claim. Replays with the same videoUrl and
// studioTakeId return the existing record; anything else conflicts.
export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  if (!checkKey(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const body = await readJson(req);
    const id = String(body.id || '');
    const claimId = String(body.claimId || '');
    const videoUrl = String(body.videoUrl || '');
    if (!id || !claimId || !videoUrl.startsWith('https://')) {
      return send(res, 400, { error: 'id, claimId and a public https videoUrl are required.' });
    }
    const group = await loadGroup(id);
    if (!group || !group.files['submitted.json']) {
      return send(res, 404, { error: 'Job not found.' });
    }
    if (group.files['completed.json']) {
      const existing = await fetchRecord(group.files['completed.json']);
      const same =
        existing.videoUrl === videoUrl &&
        Number(existing.studioTakeId) === Number(body.studioTakeId);
      if (same) return send(res, 200, { job: existing });
      return send(res, 409, { error: 'Job already completed with a different result.' });
    }
    if (group.files['failed.json']) {
      return send(res, 409, { error: 'Job already failed.' });
    }
    const claimBlob = group.files['claim.json'];
    if (!claimBlob) return send(res, 409, { error: 'Job was not claimed.' });
    const claim = await fetchRecord(claimBlob);
    if (claim.claimId !== claimId) {
      return send(res, 409, { error: 'Claim does not match the live claim.' });
    }
    const submitted = await fetchRecord(group.files['submitted.json']);
    const thumbnailUrl =
      typeof body.thumbnailUrl === 'string' && body.thumbnailUrl.startsWith('https://')
        ? body.thumbnailUrl.slice(0, 500)
        : null;
    const actualDuration =
      Number.isFinite(Number(body.durationSeconds)) && Number(body.durationSeconds) > 0 && Number(body.durationSeconds) <= 120
        ? Math.round(Number(body.durationSeconds))
        : null;
    const segmentsDone =
      Number.isFinite(Number(body.segments)) && Number(body.segments) >= 1 && Number(body.segments) <= 6
        ? Math.round(Number(body.segments))
        : null;
    const contactSheetUrl =
      typeof body.contactSheetUrl === 'string' && body.contactSheetUrl.startsWith('https://')
        ? body.contactSheetUrl.slice(0, 500)
        : null;
    const continuityUrl =
      typeof body.continuityUrl === 'string' && body.continuityUrl.startsWith('https://')
        ? body.continuityUrl.slice(0, 500)
        : null;
    const cuts = Array.isArray(body.cuts)
      ? [...new Set(body.cuts.map((c) => Math.round(Number(c))).filter((c) => Number.isFinite(c) && c >= 2 && c <= 6))].slice(0, 5)
      : [];
    const completed = {
      ...submitted,
      status: 'completed',
      videoUrl,
      thumbnailUrl,
      ...(actualDuration !== null ? { durationSeconds: actualDuration } : {}),
      ...(segmentsDone !== null ? { segments: segmentsDone } : {}),
      ...(contactSheetUrl ? { contactSheetUrl } : {}),
      ...(continuityUrl ? { continuityUrl } : {}),
      ...(cuts.length ? { cuts } : {}),
      ...(body.reencoded === true ? { reencoded: true } : {}),
      studioTakeId: body.studioTakeId != null ? Number(body.studioTakeId) : null,
      error: null,
      completedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    try {
      await putImmutable(jobPrefix() + id + '/completed.json', completed);
    } catch {
      const raced = await loadGroup(id);
      if (raced && raced.files['completed.json']) {
        const existing = await fetchRecord(raced.files['completed.json']);
        const same =
          existing.videoUrl === videoUrl &&
          Number(existing.studioTakeId) === Number(body.studioTakeId);
        if (same) return send(res, 200, { job: existing });
        return send(res, 409, { error: 'Job already completed with a different result.' });
      }
      return send(res, 500, { error: 'Could not complete the job.' });
    }
    return send(res, 200, { job: completed });
  } catch (err) {
    return send(res, 500, { error: 'Could not complete the job.' });
  }
}
