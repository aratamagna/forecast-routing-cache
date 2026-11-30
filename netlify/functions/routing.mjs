// routing.mjs — routing-cache read/write endpoint backed by Netlify Blobs.
//
//   GET  /api/routing  (public)   → the routing cache JSON (state-engine input)
//   POST /api/routing  (token)   → publish a new cache (orchestrator only)
//
// The orchestrator (timesfm-crypto-forecast/orchestrator.py) pushes the
// routing_cache.json snapshot here after each 15-min run; any state engine
// reads it via GET. GET is public by design (routing decisions are not
// secrets); POST requires ROUTING_API_TOKEN on the site.
import { getStore } from '@netlify/blobs';

const KEY = 'routing_cache.json';
const MAX_BYTES = 262144; // 256KB — the cache is ~10-20KB for a full universe

function json(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

export default async (req) => {
  // ── Public read: the state engine's contract ─────────────────────────
  if (req.method === 'GET') {
    const raw = await getStore('routing').get(KEY);
    if (!raw) {
      return json(404, { error: 'routing cache empty — orchestrator has not pushed yet' });
    }
    return new Response(raw, {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  }

  // ── Token-authenticated write: orchestrator publish ───────────────────
  if (req.method === 'POST') {
    const token = process.env.ROUTING_API_TOKEN;
    if (!token) return json(500, { error: 'ROUTING_API_TOKEN not configured on the site' });
    const auth = req.headers.get('authorization') ?? '';
    if (auth !== `Bearer ${token}`) return json(401, { error: 'unauthorized' });

    const body = await req.text();
    if (body.length > MAX_BYTES) {
      return json(413, { error: `payload too large (${body.length} > ${MAX_BYTES} bytes)` });
    }
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      return json(400, { error: 'invalid JSON' });
    }
    if (parsed?.version === undefined || parsed?.tickers === undefined) {
      return json(400, { error: 'not a routing cache document (missing version/tickers)' });
    }
    await getStore('routing').set(KEY, body);
    return json(200, { ok: true, bytes: body.length, updated_at: parsed.updated_at ?? null });
  }

  return json(405, { error: 'method not allowed' });
};

// Modern v2 API: serve directly at /api/routing (no netlify.toml redirect needed)
export const config = { path: '/api/routing' };
