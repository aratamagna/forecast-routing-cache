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

Schema del cache (producido por `orchestrator.py`):

```json
{
  "version": 1,
  "updated_at": "<ISO>",
  "tickers": { "<SYM>": { "active": bool, "strategy": "...|null", "armed_strategies": [],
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

## Seguridad

- **GET es público por diseño**: las decisiones de ruteo no son secretos (regímenes, estrategias, precios públicos). No hay claves ni P&L en el cache.
- **POST exige token**: solo el orquestador publica. Un token filtrado solo permite sobrescribir decisiones de *paper* ruteo — no toca trading ni la flota.
- El cache publicado es exactamente el que produce el orquestador; la función no transforma nada (valida forma, no fondo).
