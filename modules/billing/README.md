# SiteIntel billing

## Fresh installations

Run the API, analytics worker and audit worker against the same MongoDB replica set, Valkey and RabbitMQ. The API checks transaction support and creates missing indexes at startup. A standalone MongoDB server cannot support the transactional reservations.

No product seeding is required. Versioned products live in catalog.config.js. Keep published versions immutable and increment the version when changing a price or benefit. Orders snapshot the selected version. SEO Reports supports a website-scoped trial after successful Google synchronization. SEO purchases and All Access remain disabled pending paid synchronization validation.

Registration, email verification and website ownership verification are separate. Customers can register and verify a website for free. A trial requires a verified email and domain. For Analytics, install the current script and open the one-time link in Billing & Usage. An audit trial is reserved when the user starts the limited audit.

## Configuration

- WEBSITE_LIMIT defaults to 10.
- Configure SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS and SMTP_FROM in the backend environment. Gmail on port 587 uses SMTP_SECURE=false with mandatory STARTTLS and an app password. Signup codes expire after ten minutes. Existing unverified accounts can verify from Billing & Usage.
- ANALYTICS_SERVER_URL must be the public origin serving the tracker and ingestion API.
- MAX_ACTIVE_AUDITS defaults to 2. LIGHTHOUSE_CONCURRENCY defaults to 1 per audit. Chrome must run as an unprivileged user with sandbox support and restricted network egress.
- RAZORPAY_MODE must be test for new orders. Set RAZORPAY_CHECKOUT_ENABLED=true and supply RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and a distinct RAZORPAY_WEBHOOK_SECRET for sandbox checkout. Live orders remain disabled. Configure the webhook at /v1/billing/webhook. Full refunds revoke the purchase. Partial refunds require manual review.
- BILLING_RETENTION_ENABLED defaults to false. Enable cleanup after checking backups and email delivery. Expiry checks still apply on requests. The cleanup worker honors a 30-day Analytics grace period and sends an advance deletion warning. Missing delivery or unverified email defers expired-site deletion. Existing rows without expiry metadata need separate review.

## Verification

Run npm run test:billing for isolated tests. Run npm run test:local-billing using Node 24+ and MONGOD_PATH pointing to a local MongoDB executable for the disposable replica-set tests. These tests bind only to loopback. They mock DNS records, email delivery and Redis and do not contact a payment provider.

Run npm run build in frontend before npm run test:billing:browser in backend. Set CHROME_PATH if needed. The browser test intercepts requests and uses a simulated checkout.

## Deploying over an existing installation

Back up the database and stop old writers before upgrading the API and both workers together. Drain pending jobs first. Check for duplicate nonempty paymentId or providerId values before enabling unique indexes. Review any legacy TTL indexes on analytics expiresAt fields before rollout because those indexes can delete data during grace. Preserve orders, grants and outstanding operations. The API reads existing grants and supports prior audit credits without offering legacy products for sale. Existing documents without a retention date are excluded from automated deletion.

Confirm refunds, payment callbacks, receipts, tax treatment, queue recovery, notifications and load limits against a staging environment before any live activation. Do not deploy an old worker against new outbox messages. Roll back all processes together after draining queues.
