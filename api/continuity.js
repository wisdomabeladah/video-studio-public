import { send } from './_lib.js';
import { continuityPack } from './_segments.js';

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  return continuityPack(req, res);
}
