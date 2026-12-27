# SiteIntel billing

## Fresh installations

Run the API, analytics worker and audit worker against the same MongoDB replica set, Valkey and RabbitMQ. The API checks transaction support and creates missing indexes at startup. A standalone MongoDB server cannot support the transactional reservations.

## Version 2

Prices and benefits live in catalog.config.js. New Analytics and Audit purchases cost INR 49 each for 30 days on one verified website. All Access costs INR 79 and saves INR 19. Analytics includes 50,000 pageviews. A pack covers five audits of up to 100 pages. SEO Reports are permanently free with a rolling 90-day Search Console window.

The first eligible accepted event starts the 72-hour or 5,000-pageview trial. Email and domain verification are required. Presence and legacy setup links alone cannot activate it. An earlier Analytics purchase prevents an automatic trial after expiry. The independent trial audit allows five pages and one Lighthouse report. Normalized host and account claims both survive website removal.

Paid Analytics starts at verified confirmation or after the last paid period. Audit packs start immediately at confirmation and expire independently. Consume the earliest expiring pack first. Non-expiring v1 credits remain usable. There is no proration or automatic renewal. Existing order snapshots govern legacy captures, upgrades, refunds and usage.

Retained Analytics reports remain readable after expiry. Audit reports keep their own 90-day paid or 30-day trial window. Completed technical scans with attempted pages use one credit. The UI labels interrupted crawls or failed Lighthouse reports as partial. Failed, cancelled and zero-page scans release credits. The existing account lock also limits grandfathered multi-site owners to one running audit.

### Storage and routes

- billing_grants stores ownerId, domainIds, code, purchaseId, version, dates, features, limits and used. V2 bundles create two deterministic rows with distinct productKey values. New Analytics uses analyticsPageviews. Legacy analyticsEvents grants retain their terms. Status derives from timestamps, revocation and usage.
- billing_trials retains account claims. billing_trial_hosts uses product and normalized host as the unique ID. domain_host_locks serializes domain verification. API startup adds indexes for purchaseId, trialId and verified host lookup. Existing billing_operations, billing_slots and billing_outbox provide transactional reservations, capacity and delivery.
- billing_orders keeps snapshots and optional dismissedAt. Dismissal remains provisional until provider confirmation. Partial refunds preserve access and flag manual review. Full refunds revoke both grants. PDF invoices include both periods.
- GET /v1/public/products returns v2. GET /v1/analytics/domains/:domainId/access adds statuses and product summaries. GET /v1/billing/trials accepts domainId. POST /v1/billing/trials remains for old installation links.
- GET /v1/seo/access requires a verified owned website. POST /v1/seo/reports checks the connected Google property. POST /v1/seo/trial is retired. Existing Google credentials and stored snapshots remain untouched.
- POST /v1/billing/checkout-preview includes audit dates where applicable. POST /v1/billing/orders uses the full catalog price. POST /v1/billing/dismiss records a closed checkout. POST /v1/billing/verify and /v1/billing/webhook retain server verification. GET /v1/billing/payments includes pending, cancelled and failed attempts. GET /v1/billing/payments/:paymentId/invoice serves receipts.

### Migration and rollout

1. Rehearse on staging. Obtain explicit approval for production writes, deployment and live activation separately. Back up data and releases. Pause sales and old writers, drain queues and preserve outstanding callbacks. No pricing seed or grant conversion is required.
2. Set MONGO_URL including the intended database name. From backend run `node modules/billing/migrate-v2.js --dry-run`. Review missing host locks. Exit 2 flags shared hosts or deleted domains. Resolve these against backups before rollout. Deleted hosts cannot be inferred from account claims alone.
3. With approval run `node modules/billing/migrate-v2.js --apply`, then repeat the dry run and expect zero missing. Only absent host locks are inserted. Orders, grants and pricing remain unchanged.
4. Keep matching settings across processes. Defaults are WEBSITE_LIMIT=1, AUDIT_LIGHTHOUSE_PAGES=5 and AUDIT_MAX_DEPTH=10. Keep existing database, queue, SMTP, tracker and payment variables. Google uses GOOGLE_GSC_CLIENT_ID, GOOGLE_GSC_CLIENT_SECRET, SEO_FRONTEND_ORIGIN and SEO_TOKEN_ENCRYPTION_KEY. ALL_ACCESS_ENABLED controls the bundle separately. Keep checkout paused through validation.
5. Install with npm ci in each repository. Restart npm start, npm run worker:analytics and npm run worker:audit as separate backend processes. Build the matching frontend with npm run build and publish dist per frontend/PAGES.md. Refresh cached clients and pricing together. V1 clients cannot display v2 quotas.
6. Test payment callbacks in sandbox, Google OAuth, email delivery, browser crawling, network isolation, Valkey, queue recovery and retention on staging. Confirm tax treatment before launch.

### Tests and rollback

Run `node --test modules/billing/billing.test.js` from backend. For integration tests use a disposable loopback replica set named siLocal on port 27381. Set SI_LOCAL_TEST=1 and run `node --test modules/billing/billing.integration.test.js`. Tests create a random database and mock Razorpay.

Before any v2 sales or trial activation, pause checkout, drain work and restore the previous API, workers, frontend and settings together. Additive locks and indexes may remain. After v2 writes, keep v2 metering and reconciliation operational and roll forward a fix. Older code cannot enforce the new allowances. Reconcile payments and jobs before any approved restore. Never overwrite newer purchases with an older backup.

## Configuration

- WEBSITE_LIMIT defaults to 1.
- Configure SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS and SMTP_FROM in the backend environment. Gmail on port 587 uses SMTP_SECURE=false with mandatory STARTTLS and an app password. Signup codes expire after ten minutes. Existing unverified accounts can verify from Billing & Usage.
- ANALYTICS_SERVER_URL must be the public origin serving the tracker and ingestion API.
- MAX_ACTIVE_AUDITS defaults to 2. LIGHTHOUSE_CONCURRENCY defaults to 1 per audit. Chrome must run as an unprivileged user with sandbox support and restricted network egress.
- BILLING_RETENTION_ENABLED defaults to false. Enable cleanup after checking backups and email delivery. Expiry checks still apply on requests. The cleanup worker honors a 30-day Analytics grace period and sends an advance deletion warning. Missing delivery or unverified email defers expired-site deletion. Existing rows without expiry metadata need separate review.

## Razorpay one-time payments

Orders snapshot price, currency, website selection and fixed validity. No subscription or automatic charge is created. The catalog still controls which products can be purchased.

| Backend setting | Isolated sandbox | Production |
| --- | --- | --- |
| NODE_ENV | development or test | production |
| RAZORPAY_MODE | test | live |
| RAZORPAY_KEY_ID | rzp_test_ followed by the key ID suffix | rzp_live_ followed by the key ID suffix |
| RAZORPAY_KEY_SECRET | matching test API secret | matching live API secret |
| RAZORPAY_WEBHOOK_SECRET | separate sandbox signing secret | separate live signing secret |
| RAZORPAY_CHECKOUT_ENABLED | true only when testing checkout | false until rollout checks pass |

Use separate databases, queues, accounts and secrets for each environment. Configure the same mode across API and workers. Store credentials only in backend secret storage. Use strong unique signing secrets without spaces. Never log authentication headers, raw webhooks, secrets or checkout proofs. No Razorpay settings belong in VITE variables. The browser receives only the public key ID and checkout details.

Only literal true enables new orders. An enabled API refuses startup with invalid local settings. Credential authenticity requires Razorpay validation. Set the flag to false to pause new sales while retaining valid credentials to process outstanding callbacks, reconciliation and refunds. Keep the previous webhook secret available securely for outstanding retries when planning rotation. This handler accepts one active secret.

Production excludes test grants. Older purchaseId grants without a mode are treated as sandbox purchases because the previous creator was test-only. Review any imported unmarked purchases before rollout. Trials and grants without purchaseId or mode remain available. The host backfill is a separate operator step.

### Deployment checks

1. Set FRONTEND_ORIGINS=https://siteintelapp.vercel.app on https://siteintelapi.duckdns.org. Serve authenticated /v1 requests through a same-origin frontend reverse proxy to https://siteintelapi.duckdns.org/v1 and use VITE_API_BASE_URL=/v1 for login and billing. Direct cross-site fetches omit the current SameSite=Lax cookie. Verify login and authenticated billing history in a real browser.
2. Configure automatic capture and subscribe to payment.captured, payment.failed, order.paid and refund.processed at https://siteintelapi.duckdns.org/v1/billing/webhook in the live dashboard. Use a separate staging endpoint in test mode. Preserve the exact JSON bytes and X-Razorpay-Signature across the reverse proxy. Confirm HTTPS delivery and retries.
3. Verify the account and key pair using a read-only provider request. Test signed callbacks, failed payments, duplicate delivery and refunds in staging. The API checks the saved order ID, payment ID, amount in paise, currency and captured state against Razorpay. Full refunds revoke access permanently. Partial refunds leave access intact and set refundReview on the order for manual review.
4. Verify replica-set transactions and unique providerId/paymentId indexes. Monitor unconfirmed orders, webhook failures, pending captures and refundReview. Investigate an uncertain order before retrying payment. Enable live checkout only after verification.

## Deploying over an existing installation

Back up the database and stop old writers before upgrading the API and both workers together. Drain pending jobs first. Check for duplicate nonempty paymentId or providerId values before enabling unique indexes. Review any legacy TTL indexes on analytics expiresAt fields before rollout because those indexes can delete data during grace. Preserve orders, grants and outstanding operations. The API reads existing grants and supports prior audit credits without offering legacy products for sale. Existing documents without a retention date are excluded from automated deletion.

Confirm refunds, payment callbacks, receipts, tax treatment, queue recovery, notifications and load limits against a staging environment before any live activation. Do not deploy an old worker against new outbox messages. Follow the v2 rollback instructions above.

## Billing v2 file inventory

### backend

- `config/emailTemplates.js`
- `modules/billing/README.md`
- `modules/billing/billing.integration.test.js`
- `modules/billing/billing.test.js`
- `modules/billing/catalog.config.js`
- `modules/billing/migrate-v2.js`
- `modules/billing/routes/payment.routes.js`
- `modules/billing/services/access.service.js`
- `modules/billing/services/analyticsBilling.js`
- `modules/billing/services/catalog.service.js`
- `modules/billing/services/history.service.js`
- `modules/billing/services/hostKey.js`
- `modules/billing/services/invoice.js`
- `modules/billing/services/maintenance.js`
- `modules/billing/services/outbox.js`
- `modules/billing/services/payment.service.js`
- `modules/billing/services/trials.js`
- `modules/domains/routes/domain.routes.js`
- `modules/domains/services/domain.service.js`
- `modules/seo/routes.js`
- `modules/tracking/controllers/keyEvents.controller.js`
- `modules/web-analytics/services/webEvents.service.js`
- `modules/web-analytics/services/webQuery.service.js`
- `site-audit/config/siteAudit.config.js`
- `site-audit/engine/audit/repo.js`
- `site-audit/services/auditBilling.js`

### frontend

- `src/components/SetupState.jsx`
- `src/features/billing/BillingPage.jsx`
- `src/features/billing/Usage.jsx`
- `src/features/public/Pricing.jsx`
- `src/features/public/PublicSite.jsx`
- `src/features/public/content.js`
- `src/features/site-audit/components/AuditHistoryList.jsx`
- `src/features/site-audit/components/HeroLauncher.jsx`
- `src/features/website-analytics/WebsiteAnalytics.jsx`
- `src/pages/HomePage.jsx`
- `src/pages/SeoReports.jsx`
- `src/pages/Settings.jsx`
