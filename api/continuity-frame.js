import { send } from './_lib.js';
import { continuityFrame } from './_segments.js';

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  return continuityFrame(req, res);
}
