# forecast-routing-cache

Sitio estático en Netlify que expone el **routing cache** del orquestador de régimen (`timesfm-crypto-forecast/orchestrator.py`) vía **Netlify Blobs**:

```
orchestrator.py (cada 15 min, local)          cualquier motor de estado
        │                                            ▲
        │ POST /api/routing (Bearer token)            │ GET /api/routing (público)
        ▼                                            │
  ┌─────────────────────────────────────────────────────┐
  │  Netlify — function routing.mjs  ←→  Blobs store    │
  │  key: routing_cache.json                            │
  │  public/index.html — dashboard (auto-refresh 30s)   │
  └─────────────────────────────────────────────────────┘
```

El cache **nunca toca la flota desplegada** — es un contrato de solo lectura: el orquestador publica decisiones de ruteo (paper), los consumidores las leen.

## API

| Método | Path | Auth | Descripción |
|---|---|---|---|
| `GET` | `/api/routing` | pública | Devuelve el `routing_cache.json` crudo (schema v1). 404 mientras el orquestador no haya publicado nada |
| `POST` | `/api/routing` | `Authorization: Bearer $ROUTING_API_TOKEN` | Publica un snapshot del cache. Valida JSON + campos `version`/`tickers`; máx 256KB |
| `GET` | `/api/forecasts` | pública | Historial de forecasts de TimesFM para la comparativa forecast-vs-real. Params: `?symbol=SOL-USDC` (filtra), `?limit=N` (últimas N corridas, default 96, cap 192 = 48h) |
| `POST` | `/api/forecasts` | `Authorization: Bearer $ROUTING_API_TOKEN` | Publica un **batch** por corrida del orquestador: `{ ts, tickers: { SYM: { as_of, horizon, step_minutes, price, point[], lower[], upper[] } } }`. Upsert por `ts`, retención 192 batches |

### Comparativa forecast vs real (`/comparativa`)

Cada corrida del orquestador guarda el forecast crudo (path puntual + banda q0.1-q0.9 + precio de emisión). Las corridas posteriores traen el precio real — `comparativa.html` cruza cada paso k del forecast (`as_of + k·step`) contra la corrida cuyo `as_of` ≈ objetivo (±½ paso) y calcula por ticker: MAE, % dirección correcta y % dentro de la banda 80% a +1h y +6h.

Schema del cache (producido por `orchestrator.py`):

```json
{
  "version": 1,
  "updated_at": "<ISO>",
  "tickers": { "<SYM>": { "symbol": "<SYM>", "active": bool, "strategy": "...|null", "armed_strategies": [],
    "regime": "<estable>", "pending": "n/N|null", "forecast": {...}, "market": {...},
    "stable_since": "<ISO>", "updated_at": "<ISO>" } },
  "active_list": ["ETH-USDC"],
  "routing": [{ "symbol": "ETH-USDC", "strategy": "mean_reversion" }]
}
```

El motor de estado mínimo consume `routing` (pares activos símbolo→estrategia); el detalle por ticker está para contexto y auditoría.

## Configuración

| Env var (sitio Netlify) | Descripción |
|---|---|
| `ROUTING_API_TOKEN` | Token compartido con el orquestador para el POST. Sin él, el POST rechaza con 500 |

El orquestador lee de su propio entorno (o `.env` junto a `orchestrator.py`):

```
ROUTING_PUSH_URL=https://<site>.netlify.app/api/routing
ROUTING_PUSH_TOKEN=<mismo valor que ROUTING_API_TOKEN>
```

## Deploy

```powershell
npx netlify-cli login                                  # una vez
cd C:\git\forecast-routing-cache
npx netlify-cli sites:create --name forecast-routing-cache
npx netlify-cli env:set ROUTING_API_TOKEN "<genera un token aleatorio>" --site <site-id>
npx netlify-cli deploy --prod --functions netlify/functions --dir public
```

(O conecta el repo desde app.netlify.com: build command vacío, publish `public/`, functions `netlify/functions/`, y setea la env var.)

## Desarrollo local

```powershell
npm install
$env:ROUTING_API_TOKEN = "dev-token"; npx netlify-cli dev --offline
# GET  http://localhost:8888/api/routing        → 404 (vacío)
# POST con token válido + JSON                  → 200
# GET                                           → el JSON publicado
```

## ¿Cuándo se actualizan los datos? (modelo de frescura)

El sitio es **100% pasivo**: no consulta mercados, no computa régimen, no tiene cron propio. Solo **almacena y sirve** lo que el orquestador publica. Por diseño — el TimesFM y la lógica de ruteo viven en tu máquina, el sitio es solo el punto de exposición.

```
Task Scheduler (15 min) ──▶ orchestrator.py (local) ──▶ routing_cache.json (local)
                                │                        │
                                │  GET market-structure   └── fuente de verdad local
                                ▼
                        POST /api/routing ──▶ Netlify Blobs ──▶ GET lo sirve tal cual
```

- El cache publicado se actualiza **cada vez que corre el orquestador** (15 min una vez agendado). Entre corridas, el GET devuelve el último snapshot — sin cambios.
- Si el orquestador deja de correr (o el server TimesFM local está caído), el sitio **sigue sirviendo el último snapshot**. La antigüedad es visible: `updated_at` en el JSON, y el dashboard marca `⚠ STALE` si supera ~30 min.
- Un fetch fallido de un ticker **no cambia su ruteo** (outage-safe): el snapshot conserva el estado previo con el error marcado. Una caída de datos nunca desactiva un ticker.

## Exposición

| Ruta | Qué es | Consumidor |
|---|---|---|
| `GET /api/routing` | **El JSON crudo** — exactamente los bytes que publicó el orquestador (`Content-Type: application/json`, sin transformar, `no-store`). Esta es la función de datos, independiente del visualizador | motor de estado, scripts, el propio dashboard |
| `POST /api/routing` | Publicación de snapshot (Bearer token, valida forma, cap 256KB) | orquestador |
| `/` | **Visualizador** — HTML estático que hace `fetch('/api/routing')` cada 30s y renderiza. No tiene lógica de datos propia; consume el mismo contrato que tu motor de estado | humano |

El motor de estado y el dashboard leen **el mismo endpoint** — una sola fuente de verdad, cero duplicación de lógica.

## Seguridad

- **GET es público por diseño**: las decisiones de ruteo no son secretos (regímenes, estrategias, precios públicos). No hay claves ni P&L en el cache.
- **POST exige token**: solo el orquestador publica. Un token filtrado solo permite sobrescribir decisiones de *paper* ruteo — no toca trading ni la flota.
- El cache publicado es exactamente el que produce el orquestador; la función no transforma nada (valida forma, no fondo).
