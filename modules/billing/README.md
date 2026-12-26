# SiteIntel billing

## Fresh installations

Run the API, analytics worker and audit worker against the same MongoDB replica set, Valkey and RabbitMQ. The API checks transaction support and creates missing indexes at startup. A standalone MongoDB server cannot support the transactional reservations.

No product seeding is required. Versioned products live in catalog.config.js. Keep published versions immutable and increment the version when changing a price or benefit. Orders snapshot the selected version. SEO Reports supports a website-scoped trial after successful Google synchronization. Standalone SEO purchases remain disabled. All Access uses the existing combined grant and requires configured Search Console credentials. With Razorpay test mode, checkout is available unless ALL_ACCESS_ENABLED=false. Live bundle checkout requires ALL_ACCESS_ENABLED=true in addition to valid live payment and SEO settings. Validate paid Google synchronization, bundle expiry and refund handling in staging before enabling live sales. Restart the API after configuration changes.

Registration, email verification and website ownership verification are separate. Customers can register and verify a website for free. A trial requires a verified email and domain. For Analytics, install the current script and open the one-time link in Billing & Usage. An audit trial is reserved when the user starts the limited audit.

## Configuration

- WEBSITE_LIMIT defaults to 10.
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

Production excludes test grants. Older purchaseId grants without a mode are treated as sandbox purchases because the previous creator was test-only. Review any imported unmarked purchases before rollout. Trials and grants without purchaseId or mode remain available. No migration runs.

### Deployment checks

1. Set FRONTEND_ORIGINS=https://siteintelapp.vercel.app on https://siteintelapi.duckdns.org. Serve authenticated /v1 requests through a same-origin frontend reverse proxy to https://siteintelapi.duckdns.org/v1 and use VITE_API_BASE_URL=/v1 for login and billing. Direct cross-site fetches omit the current SameSite=Lax cookie. Verify login and authenticated billing history in a real browser.
2. Configure automatic capture and subscribe to payment.captured, payment.failed, order.paid and refund.processed at https://siteintelapi.duckdns.org/v1/billing/webhook in the live dashboard. Use a separate staging endpoint in test mode. Preserve the exact JSON bytes and X-Razorpay-Signature across the reverse proxy. Confirm HTTPS delivery and retries.
3. Verify the account and key pair using a read-only provider request. Test signed callbacks, failed payments, duplicate delivery and refunds in staging. The API checks the saved order ID, payment ID, amount in paise, currency and captured state against Razorpay. Full refunds revoke access permanently. Partial refunds leave access intact and set refundReview on the order for manual review.
4. Verify replica-set transactions and unique providerId/paymentId indexes. Monitor unconfirmed orders, webhook failures, pending captures and refundReview. Investigate an uncertain order before retrying payment. Enable live checkout only after verification.

## Verification

Run npm run test:billing for isolated tests. Run npm run test:local-billing using Node 24+ and MONGOD_PATH pointing to a local MongoDB executable for the disposable replica-set tests. These tests bind only to loopback. They mock DNS records, email delivery and Redis and do not contact a payment provider.

Run npm run build in frontend before npm run test:billing:browser in backend. Set CHROME_PATH if needed. The browser test intercepts requests and uses a simulated checkout.

## Deploying over an existing installation

Back up the database and stop old writers before upgrading the API and both workers together. Drain pending jobs first. Check for duplicate nonempty paymentId or providerId values before enabling unique indexes. Review any legacy TTL indexes on analytics expiresAt fields before rollout because those indexes can delete data during grace. Preserve orders, grants and outstanding operations. The API reads existing grants and supports prior audit credits without offering legacy products for sale. Existing documents without a retention date are excluded from automated deletion.

Confirm refunds, payment callbacks, receipts, tax treatment, queue recovery, notifications and load limits against a staging environment before any live activation. Do not deploy an old worker against new outbox messages. Roll back all processes together after draining queues.
