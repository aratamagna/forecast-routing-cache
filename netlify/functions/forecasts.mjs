// forecasts.mjs — TimesFM forecast history for the forecast-vs-actual comparativa.
//
//   GET  /api/forecasts  (public)  → history JSON: batches of per-ticker forecasts
//                                    ?symbol=SOL-USDC  keep only that ticker
//                                    ?limit=N          last N batches (default 96)
//   POST /api/forecasts  (token)   → upsert one orchestrator-run batch
//
// Each orchestrator run (15 min) POSTs one batch:
//   { "ts": "<run ISO>", "tickers": { "SOL-USDC": {
//       "as_of": "<candle close ISO>", "horizon": 24, "step_minutes": 15,
//       "price": 58.73,                 // market price at issue (as_of)
//       "point":  [24 numbers],         // TimesFM point path, step k = as_of + k*15m
//       "lower":  [24 numbers],         // q0.1 (80% band)
//       "upper":  [24 numbers] } } }    // q0.9
//
// The batch is upserted by `ts` (a re-push for the same run replaces it),
// batches stay sorted by ts and the list is capped to MAX_BATCHES (48h at
// 15-min cadence). Later batches carry the realized price — a comparativa
// view joins forecast step k against the batch whose as_of ≈ as_of + k*step.
import { getStore } from '@netlify/blobs';

const KEY = 'forecast_history.json';
const MAX_BATCHES = 192;  // 48h of 15-min runs
const MAX_BYTES = 262144; // 256KB per POST (one batch is ~5-10KB)

const NUM = (v) => typeof v === 'number' && Number.isFinite(v);

function json(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function sanitizeTicker(t) {
  if (!t || typeof t !== 'object') return null;
  const point = Array.isArray(t.point) ? t.point.filter(NUM) : null;
  if (!point || !point.length || !NUM(t.price)) return null;
  return {
    as_of: typeof t.as_of === 'string' ? t.as_of : null,
    horizon: NUM(t.horizon) ? t.horizon : null,
    step_minutes: NUM(t.step_minutes) ? t.step_minutes : null,
    price: t.price,
    point,
    lower: Array.isArray(t.lower) ? t.lower.filter(NUM) : [],
    upper: Array.isArray(t.upper) ? t.upper.filter(NUM) : [],
  };
}

export default async (req) => {
  const store = getStore('routing');

  // ── Public read: comparativa views / scripts ──────────────────────────
  if (req.method === 'GET') {
    const raw = await store.get(KEY);
    if (!raw) {
      return json(404, { error: 'no forecast history yet — orchestrator has not pushed' });
    }
    let doc;
    try {
      doc = JSON.parse(raw);
    } catch {
      return json(500, { error: 'stored history is corrupt' });
    }
    const url = new URL(req.url);
    const symbol = (url.searchParams.get('symbol') ?? '').toUpperCase();
    const limit = Math.max(1, Math.min(
      Number.parseInt(url.searchParams.get('limit') ?? '96', 10) || 96,
      doc.max_batches ?? MAX_BATCHES,
    ));
    let batches = doc.batches ?? [];
    if (symbol) {
      batches = batches
        .map((b) => ({ ts: b.ts, tickers: b.tickers?.[symbol] ? { [symbol]: b.tickers[symbol] } : {} }))
        .filter((b) => Object.keys(b.tickers).length);
    }
    batches = batches.slice(-limit);
    return json(200, {
      version: doc.version ?? 1,
      max_batches: doc.max_batches ?? MAX_BATCHES,
      count: batches.length,
      batches,
    });
  }

  // ── Token-authenticated write: orchestrator publish (same token as routing) ─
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
    if (!parsed || typeof parsed.ts !== 'string' || !parsed.tickers || typeof parsed.tickers !== 'object') {
      return json(400, { error: 'expected { ts: "<ISO>", tickers: { SYM: { price, point[] } } }' });
    }
    const tickers = {};
    for (const [sym, rec] of Object.entries(parsed.tickers)) {
      const clean = sanitizeTicker(rec);
      if (clean) tickers[sym.toUpperCase()] = clean;
    }
    if (!Object.keys(tickers).length) {
      return json(400, { error: 'no valid ticker records (each needs finite price + point[])' });
    }

    // Load previous history (tolerate a corrupt blob by starting fresh)
    const doc = { version: 1, max_batches: MAX_BATCHES, batches: [] };
    const raw = await store.get(KEY);
    if (raw) {
      try {
        const prev = JSON.parse(raw);
        if (prev?.version === 1 && Array.isArray(prev.batches)) {
          doc.batches = prev.batches;
          doc.max_batches = prev.max_batches ?? MAX_BATCHES;
        }
      } catch {
        // corrupt history — start fresh
      }
    }

    // Upsert by ts, keep chronological order, cap retention
    doc.batches = doc.batches.filter((b) => b.ts !== parsed.ts);
    doc.batches.push({ ts: parsed.ts, tickers });
    doc.batches.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
    doc.batches = doc.batches.slice(-doc.max_batches);

    const out = JSON.stringify({ version: 1, max_batches: doc.max_batches, batches: doc.batches });
    await store.set(KEY, out);
    return json(200, {
      ok: true,
      bytes: out.length,
      batches: doc.batches.length,
      tickers: Object.keys(tickers).length,
    });
  }

  return json(405, { error: 'method not allowed' });
};

// Modern v2 API: serve directly at /api/forecasts (no netlify.toml redirect needed)
export const config = { path: '/api/forecasts' };
