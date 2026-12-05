# Unified PoS / Online Ordering / Admin: v2

Fastify + strict TypeScript + Prisma/PostgreSQL + Redis + Zod. The three UIs are plain JavaScript served by the API
itself (same origin: no CORS, strict CSP, no build step).

| URL | App | Who |
|---|---|---|
| `/` | Online storefront (menu, cart, checkout, order tracking) | Customers / guests |
| `/pos` | PoS terminal | Cashiers, managers |
| `/admin` | Dashboard, live orders, products & stock, setup, staff, audit | Managers, kitchen, SuperAdmin |

## Run
```bash
docker compose up -d
npm install
npx prisma migrate dev          # first time only (v2 has NO schema changes vs. Milestone 1)
npm run db:integrity            # first time only
SEED_DEMO_DATA=true npm run db:seed   # sample menu + demo staff (dev only)
npm run dev
```
Demo logins (only with `SEED_DEMO_DATA=true`): `cashier@example.com` / `cashier-demo-pass-1` (PIN 1234),
`kitchen@example.com` / `kitchen-demo-pass-1` (PIN 5678), `manager@example.com` / `manager-demo-pass-1`, plus your SuperAdmin.

## Tests
`npm test` (21 unit/integration-style tests: pricing engine, RBAC matrix, audit hash chain, webhook signatures, static-file security).

## How the important parts work
- **Server-side money**: clients send only product ids, quantities and option ids. `orders/pricing.ts` computes tax, discounts,
  delivery and tip from DB prices; the same engine powers `/quote` and checkout, so the screen total is the charged total.
- **No overselling**: stock is decremented with a conditional `UPDATE ... WHERE stockQty >= qty` inside the order transaction,
  with an append-only stock ledger. Abandoned online checkouts release their stock after `PENDING_PAYMENT_TTL_MINUTES`.
- **Idempotent checkout**: POS and storefront send an idempotency key; retries never create duplicate orders.
- **Payments**: POS cash/card/wallet incl. split payments and change. Online uses a provider abstraction with a *sandbox*
  provider (test tokens, no card numbers ever reach the server). `POST /api/webhooks/payments` verifies a Stripe-style
  `t=…,v1=HMAC-SHA256` signature with replay protection and de-duplicates events.
- **Audit**: refunds, voids, price overrides, discounts, price changes, tax changes, stock adjustments, role changes, PIN changes,
  shift open/close and logins are hash-chained in the same transaction as the change. `/admin → Audit log → Verify integrity`.

## Not included yet (honest list)
- Real Stripe: needs Stripe.js card fields + PaymentIntent creation. Only `createSandboxIntent` and the confirm UI change; the signed
  webhook endpoint already uses Stripe's signature scheme.
- Email/SMS notifications, delivery driver tracking, receipt printer drivers (browser print only), multi-store.
- Live updates use short polling (5 s queue, 15 s availability). Server-Sent Events can replace it.

## Deploy on Render
1. Push this project to the ROOT of a GitHub repo (`render.yaml` must sit at the top level).
2. Render > New > Blueprint > pick the repo. Enter `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` (12+ chars) when asked.
3. Every start syncs the tables (`prisma db push`), applies the idempotent integrity SQL and creates the first admin if missing.
Free-tier notes: the web service sleeps when idle (~50 s cold start) and free Postgres expires after ~30 days.
