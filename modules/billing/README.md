# SiteIntel product catalog

The public landing and pricing pages use GET /v1/public/products.
GET /v1/public/products/:code returns one visible version or 404.
The list is public, has a 60-second cache lifetime, and includes no account or payment data.
The application does not seed products on startup.

## Deployment

Run these commands from backend with the intended environment selected.
Use a MongoDB replica set or a sharded cluster with transaction support.

1. Run `npm run catalog:validate` for an offline check of the approved version 2 catalog.
2. Run `npm run test:catalog` for schema and HTTP behavior tests.
3. Before directing traffic to the new pricing UI, run `npm run catalog:seed` on the target database.
   This creates the unique code/version index, then appends the approved revisions in a transaction.
   It upgrades original previews, retires ONE_TIME_FROM and adds four standalone offers.
   The result is eight visible products. Customized previews are protected.
   It never replaces an existing version. The CLI resolves MONGO_URL, MONGODB_URL, then MONGODB_URI.
4. Verify the public endpoints and the pricing page. An unseeded database returns an empty list.
   A database failure produces an error rather than a fallback price.

## Revisions

Use a JSON array of complete records matching catalog.config.js. Include only one revision per code per batch.
Validate with `npm run catalog:validate -- --file=products.json`.
Apply the same file with `npm run catalog:seed -- --file=products.json`.
Use a new integer version for every change, including retirement or rollback.
A repeated identical revision is a no-op. A conflicting version fails.
Concurrent updates with the same version are protected by the unique index.

Drafts stay private. The highest non-draft revision wins. A retired revision removes the offer.
Preview records disclose pricing only. Published records require explicit policy fields.
The one-time starting price is a display entry, not a purchasable service.
Preview offers cannot create orders or access grants.
Keep private and provider-specific data outside product records.

## Database integration test

Set CATALOG_TEST_URI to a disposable loopback MongoDB replica set URI with no database name.
Run `node modules/billing/catalog.integration.test.js` from backend.
The test requires an ephemeral database server, creates an isolated randomly named database,
and never uses the application connection string. Dispose of the test server after the run.

## Domain access

GET /v1/analytics/domains/:domainId/access returns private grant summaries for
the authenticated owner of an active verified site. An empty list means no grants.
The version 2 catalog publishes DOMAIN_TRIAL. Successful
verification starts the seven-day clock from the saved verification date.
Reverification retries a failed grant without extending the clock. Verification
returns trialSetupFailed if billing is unavailable. Existing sites need separate
rollout review before enforcement.

billing_grants retains the normalized hostname as a permanent trial claim in _id.
Do not TTL these records. Each grant snapshots limits and features and binds
domainIds to an owner. Index ownerId and domainIds together before rollout.
billing_operations uses an owner and server operation ID pair as _id. Keep this
ledger through the retry horizon. Provision both collections before transactions.
Only enqueue a new job when reserveUsage returns duplicate false. Settle once
on terminal success (consumed) or terminal failure (released). Queue integration
and recovery of abandoned reservations remain separate rollout steps.
Run node modules/billing/access.test.js offline.

## One-time checkout

Checkout defaults to off. The catalog seed command provisions the billing indexes.
Use a transaction-capable database and separate test and live databases.
Publish exact paid products before testing. Set RAZORPAY_KEY_ID,
RAZORPAY_KEY_SECRET and a separate RAZORPAY_WEBHOOK_SECRET on the server only.
Enable automatic capture in Razorpay. Subscribe to payment.captured, order.paid
and refund.processed at POST /v1/billing/webhook over HTTPS. Preserve the raw body.
Set RAZORPAY_CHECKOUT_ENABLED=true only after provisioning and testing.
Turning it off stops new orders while allowing outstanding payments to settle.

POST /v1/billing/orders requires authentication and JSON containing code, version,
domainIds (verified UUIDs) and requestId (a UUID reused for retries of the same checkout).
Pass the returned data to Standard Checkout. POST the three Razorpay success
fields to /v1/billing/verify as authenticated JSON. A pending response grants
nothing. A captured payment grants access once from first settlement. Account
offers share quotas across the selected sites. A new purchase creates a separate
grant with its own validity window. A full refund revokes the grant. Review partial
refunds manually. No automatic renewal or recurring mandate is created.

Monitor creating and unconfirmed orders after provider timeouts and reconcile
by receipt in Razorpay before retrying. Monitor webhook failures and replay
missed events. Test callback loss, capture delays, duplicate deliveries, refunds
and concurrent settlement in Razorpay test mode before enabling live checkout.
Run node modules/billing/payment.test.js for offline provider simulations.

## Site Audit rollout

Deploy the worker before enabling BILLING_ENFORCE_AUDITS=true on every API
instance. The flag defaults off while products remain previews. Require a replica
set, the owner/request unique index on audits, and the billing indexes before
rollout. New metered audits reserve a run and a concurrency slot on one eligible
grant in the same transaction as audit creation. The cap is per grant and shared
across its selected sites. Completed audits consume one run. Failed or cancelled
audits restore it. All terminal states release the slot. Active metered audits
must stop before deletion. Disabling enforcement does not stop settlement.

Workers retry pending settlements at startup and every minute. Audits without
updates for the configured maximum duration (24 hours by default) are marked
failed or cancelled before restoration. Monitor billingPending on terminal
records. Exercise simultaneous starts, queue outages, broker redelivery and
worker restarts on a disposable replica set with RabbitMQ before enabling.

## Lighthouse rollout

Deploy updated workers before setting BILLING_ENFORCE_LIGHTHOUSE=true on all
API instances. Each new audit records the setting. Previously queued jobs keep
their original behavior. Enable site audit and Lighthouse enforcement together
for paid rollout, after provisioning transaction support and published limits.

One run covers one eligible page and one device strategy. The single report offer reserves one Lighthouse run for a homepage scan without an audit charge. The launcher defaults
to off for metered reports. Mobile and desktop together use two runs per page.
A successful report is charged when its result document is saved, even if a
later step of the parent audit fails. Runtime errors and cancelled in-flight
reports restore the run. Quota denial skips remaining reports and preserves
the crawl. Results are keyed by audit, page and device for duplicate delivery.

Workers release abandoned report reservations after the configured run timeout
plus five minutes. A late worker cannot commit an expired reservation. GridFS
uploads precede the result transaction. A crash can leave unreferenced files
until audit deletion. Check storage and recovery during rollout testing.
Run node modules/billing/lighthouse.test.js for offline checks.

## Analytics rollout

Keep BILLING_ENFORCE_ANALYTICS off until the API and analytics worker can be
deployed together with matching configuration, published benefits, source
unique indexes, and a transaction-capable MongoDB deployment. Drain pending
beacons during cutover. Both processes must use the same flag. Test duplicate
beacons, simultaneous requests for the last unit, rollback and RabbitMQ
redelivery before production use.

The worker bills each inserted pageview once. The API bills each new stored
tracker event (first_visit, custom or conversion) once. Generated pageview
events, derived events and presence heartbeats use no additional units.
The source insert and quota increment share a Mongoose transaction using
transactionAsyncLocalStorage. Pageview HTTP 202 confirms queue acceptance.
The worker discards permanently ineligible beacons without retrying. Exhausted
meters stop new inserts while historical reports remain readable during access.

The longest active analytics entitlement defines the reporting window in UTC
calendar days including today. Shorter comparisons are omitted if their start
falls outside it. CSV requires the export feature. Retention on newly metered
records is stamped at ingestion. Renewals do not rewrite previous expiry dates.
Older unmetered records remain subject to the query window without a TTL date.

Run node scripts/analytics-retention.js for an offline TTL index preview.
The separate --apply option creates expiry indexes and can permanently delete
expired records via MongoDB's TTL monitor. Review backups and retention policy
before using it. Disabling metering does not disable previously created indexes.
The five collections cover visitor, session, pageview, event and daily statistics
records. Shared IP lookup caches are independent of per-site retention.
