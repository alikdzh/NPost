# NPost Unified Architecture

## 1. System Architecture
NPost runs as a single modular monolith combining the Telegram Mini App React SPA, integrated Admin/Developer Console, REST API (`/api/v1/*`), WebSocket hub (`/ws`), and Telegram Bot Webhook (`/api/v1/telegram/webhook`) on one unified server and database.

## 2. Authentication & Security
- **Telegram Mini App Auth (`POST /api/v1/auth/telegram`)**: Verifies `initData` via official HMAC-SHA256 (`WebAppData` + `TELEGRAM_BOT_TOKEN`) with `timingSafeEqual` and `auth_date` freshness checks.
- **Sessions**: Server-signed Bearer tokens stored strictly in client memory (never `localStorage`), validated against the `sessions` table on every protected request.
- **RBAC (`USER`, `SUPPORT`, `MODERATOR`, `ADMIN`, `DEVELOPER`)**: Granular permission enforcement (`users.view`, `posts.moderate`, `wallet.adjust`, `roles.manage`, `system.configure`, etc.). `ADMIN` cannot grant or revoke `DEVELOPER` privileges.

## 3. Streak Engine & Economy
- **Timezone-Aware Boundaries**: Server computes `YYYY-MM-DD` in each user's IANA timezone and enforces uniqueness via `(streak_type, streak_id, user_id, day_key)`.
- **Atomic Ledger**: Gifts, coin rewards, and admin adjustments execute inside `BEGIN IMMEDIATE` database transactions with immutable `wallet_transactions` and `admin_audit_logs`.
- **Telegram Stars**: Uses `/api/v1/coins/create-stars-invoice` (`XTR`) and verifies `successful_payment` inside the webhook when `TELEGRAM_BOT_TOKEN` is configured.
