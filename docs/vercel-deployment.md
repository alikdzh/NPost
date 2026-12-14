# NPost — Vercel & MongoDB Atlas Deployment Guide

This guide covers deploying **NPost** (Vite React frontend + Express REST API serverless handler + **MongoDB Atlas**) to **Vercel**.

---

## 1. Architecture Overview on Vercel

| Layer | File / Entry Point | How Vercel Hosts It |
|---|---|---|
| **Frontend SPA** | `index.html`, `src/*` -> `dist/` | Built via `npm run build` (`vite build`) and served on Vercel's Edge Network. |
| **SPA Routing** | `vercel.json` (`rewrites`) | Non-API paths (`/home`, `/profile/*`, `/admin/*`, etc.) rewrite to `/index.html`. |
| **Serverless API** | `api/index.js` (bundled from `src/server/vercelHandler.ts`) | All `/api/*` requests rewrite to `api/index.js` running Express in Node.js 22.x (`maxDuration: 30s`). |
| **Database** | `src/server/db/database.ts` + `src/server/db/config.ts` | Connects to **MongoDB Atlas** via `MONGODB_URI` and selects the database explicitly via `MONGODB_DB_NAME` (defaults to `npost`). |

> **Important Deployment Notes**
> 1. **Shared MongoDB Atlas Cluster Isolation**: Set `MONGODB_DB_NAME` (for example `npost`) in Vercel Environment Variables. Even if `MONGODB_URI` ends with `.mongodb.net/` and shares the same Atlas cluster with another bot, `MONGODB_DB_NAME` keeps all NPost collections in their own isolated database.
> 2. **Upload Size Limit**: Vercel enforces a **4.5 MB** request payload ceiling on Serverless Functions (keep profile cover videos/GIFs under ~4 MB when hosted purely on Vercel serverless, vs 10 MB on a dedicated Node server).
> 3. **WebSockets**: Vercel Serverless Functions do not maintain long-lived `/ws` connections; the frontend handles WebSocket absence gracefully and falls back to API refreshes.
> 4. **Telegram Mini App Framing**: `vercel.json` intentionally avoids `X-Frame-Options: DENY` so Telegram WebView and `web.telegram.org` can embed the Mini App cleanly.

---

## 2. Required Environment Variables

Configure these in **Vercel Dashboard -> Project -> Settings -> Environment Variables**:

| Variable | Required | Value / Notes |
|---|---|---|
| `MONGODB_URI` | Yes | MongoDB Atlas SRV connection string (`mongodb+srv://<user>:<password>@<cluster>.mongodb.net/?appName=NPost`). Allow `0.0.0.0/0` in Atlas **Network Access** for Vercel serverless functions. |
| `MONGODB_DB_NAME` | Yes | Database name inside your Atlas cluster, e.g. `npost` (keeps NPost isolated from any other bots on the same cluster). |
| `APP_URL` | Yes | Your Vercel HTTPS URL, e.g. `https://npost-app.vercel.app` (no trailing slash). |
| `TELEGRAM_BOT_TOKEN` | Yes | Bot API token from `@BotFather`. |
| `TELEGRAM_BOT_USERNAME` | Yes | Bot username without `@`, e.g. `your_npost_bot`. |
| `TELEGRAM_WEBHOOK_SECRET` | Yes | Random 32+ hex string (`openssl rand -hex 32`) matching `secret_token` in `setWebhook`. |
| `SESSION_SECRET` | Yes | Random 32+ hex string (`openssl rand -hex 32`) so signed Bearer tokens remain valid across serverless invocations. |
| `ADMIN_TELEGRAM_IDS` | Recommended | Comma-separated numeric Telegram User IDs automatically granted `ADMIN` role on sign-in (find your numeric ID via `@userinfobot`). |
| `DEVELOPER_TELEGRAM_IDS` | Optional | Comma-separated numeric Telegram User IDs automatically granted `DEVELOPER` role on sign-in (includes system & RBAC settings). |
| `ALLOW_PREVIEW_AUTH` | Production | Set to `false` in Production so only verified Telegram `initData` logins are accepted. |

> **Clean Public Startup**: On a fresh database, NPost initializes only system catalogs (roles, gifts, achievements, and default platform settings) with zero demo users or sample posts. Any user signing in via Telegram whose numeric Telegram ID matches `ADMIN_TELEGRAM_IDS` or `DEVELOPER_TELEGRAM_IDS` is automatically elevated and authorized on every request.

---

## 3. Deploy via Vercel Dashboard (GitHub) or CLI

### Option A: Vercel CLI
```bash
# 1. Install Vercel CLI globally
npm i -g vercel

# 2. Authenticate and link project
vercel login
vercel

# 3. Set production environment variables
vercel env add MONGODB_URI production
vercel env add MONGODB_DB_NAME production
vercel env add TELEGRAM_BOT_TOKEN production
vercel env add TELEGRAM_WEBHOOK_SECRET production
vercel env add TELEGRAM_BOT_USERNAME production
vercel env add ADMIN_TELEGRAM_IDS production
vercel env add DEVELOPER_TELEGRAM_IDS production
vercel env add SESSION_SECRET production
vercel env add APP_URL production
vercel env add ALLOW_PREVIEW_AUTH production

# 4. Deploy to production
vercel --prod
```

### Option B: GitHub Integration
1. Push this repository to GitHub.
2. In Vercel Dashboard, click **Add New -> Project** and import the repository.
3. Verify **Node.js Version** under **Project Settings -> Build & Deployment** is set to **22.x** (matching `package.json` `engines.node`).
4. Add the environment variables from Section 2 and click **Deploy**.

---

## 4. Connect Telegram Bot & Webhook

Once your production domain `https://<YOUR_VERCEL_DOMAIN>` is live:

1. **Register the Webhook**:
   ```bash
   curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
     -H "Content-Type: application/json" \
     -d '{
       "url": "https://<YOUR_VERCEL_DOMAIN>/api/v1/telegram/webhook",
       "secret_token": "<TELEGRAM_WEBHOOK_SECRET>"
     }'
   ```
2. **Verify Webhook Status**:
   ```bash
   curl "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/getWebhookInfo"
   ```
3. **Configure Mini App URL in `@BotFather`**:
   - Run `/newapp` or `/setmenubutton` in `@BotFather` and set the Web App URL to `https://<YOUR_VERCEL_DOMAIN>`.

---

## 5. Post-Deploy Verification Checklist

1. **API Healthcheck**:
   Visit `https://<YOUR_VERCEL_DOMAIN>/api/v1/health` -> expects `{"ok":true,"service":"npost-api","runtime":"vercel-serverless","database":"mongodb",...}`.
2. **SPA Route Fallback**:
   Navigate directly to `https://<YOUR_VERCEL_DOMAIN>/profile` or `/explore` and refresh -> verifies `vercel.json` serves `index.html` cleanly.
3. **Telegram Mini App Auth**:
   Open your bot in Telegram -> send `/start` -> tap **Open NPost Mini App** -> confirm automatic login via verified `initData` and persistence in your `MONGODB_DB_NAME` MongoDB Atlas database.
