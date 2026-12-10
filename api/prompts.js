import {
  send,
  readJson,
  checkKey,
  newJobId,
  jobPrefix,
  putImmutable,
  listJobBlobs,
  groupBlobs,
  groupStatus,
} from './_lib.js';

const MAX_QUEUED = 20;

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  try {
    const body = await readJson(req);
    const prompt = String(body.prompt || '').trim();
    const aspectRatio = body.aspectRatio === '16:9' ? '16:9' : '9:16';
    const language = String(body.language || 'English').slice(0, 60) || 'English';
    const character = String(body.character || '').slice(0, 500);
    if (prompt.length < 3) return send(res, 400, { error: 'Please enter a video prompt.' });
    if (prompt.length > 2000) return send(res, 400, { error: 'Prompt is too long (max 2000 characters).' });

    const groups = groupBlobs(await listJobBlobs());
    let waiting = 0;
    for (const g of groups.values()) {
      const s = groupStatus(g);
      if (s === 'queued' || s === 'generating') waiting++;
    }
    if (waiting >= MAX_QUEUED) {
      return send(res, 429, { error: 'The queue is full right now. Please try again shortly.' });
    }

    const now = new Date().toISOString();
    const job = {
      id: newJobId(),
      prompt,
      aspectRatio,
      language,
      character,
      status: 'queued',
      videoUrl: null,
      error: null,
      createdAt: now,
      updatedAt: now,
    };
    await putImmutable(jobPrefix() + job.id + '/submitted.json', job);
    return send(res, 201, { job });
  } catch (err) {
    return send(res, 500, { error: 'Could not save your prompt. Please try again.' });
  }
}
