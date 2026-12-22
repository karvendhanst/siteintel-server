# SiteIntel billing release checklist

Run backend commands from backend. The application has separate API, analytics
worker and audit worker processes. Use a single release version across all three.

## Offline checks

1. Run npm run test:billing with Node 26. This suite uses mocks and loopback HTTP.
2. In frontend, run npm run build. In backend, run npm run test:billing:browser
   with CHROME_PATH pointing to an existing Chrome executable. Browser requests
   are intercepted and checkout uses a stub.
3. Run npm run catalog:validate and node scripts/analytics-retention.js. Both
   preview changes without connecting to MongoDB.
4. Run npm run billing:check -- --file=products.json with the full proposed
   production catalog and environment. Without a file the version 2 launch catalog is checked. Exit code 1 indicates missing settings
   or offers. Exit code 2 indicates invalid arguments or an unreadable file.
   Passing this command only confirms static configuration.

## Decisions before activation

- Review the approved quotas in launch.config.js. Run npm run catalog:seed
  to upgrade the original five previews. Use higher versions for later changes.
- Confirm the per-host trial policy, the rollout for existing verified sites,
  shared site quotas, cancellation refunds, immediately starting renewals,
  separate device charges, UTC retention boundaries and partial refund handling.
- Confirm the deployment targets, secure frontend origins, worker environment,
  tax receipt requirements and a recovery owner for payment discrepancies.

## Isolated staging

1. Use a disposable local replica set with no production credentials. Set
   CATALOG_TEST_URI and BILLING_TEST_URI to loopback MongoDB URIs with an empty
   database path. Run node modules/billing/catalog.integration.test.js and
   node modules/billing/usage.integration.test.js separately. Each creates a
   random test database. Neither test cleans up data on other databases.
2. Provision isolated Redis, RabbitMQ, MongoDB and Chrome. Apply the staging
   catalog using npm run catalog:seed -- --file=products.json. Verify unique
   indexes for requests, events and payments. Review retention expiry dates
   before separately provisioning TTL indexes. See README.md.
3. Deploy API and workers with matching flags. Use only test keys and a separate
   webhook secret in staging. Check /v1/health/ready and both queue consumers.
   Verify /v1/public/products against the intended published revisions.
4. Register a controlled domain. Verify twice and re-register it with a second
   test account. Check that no additional trial is issued and no history leaks.
   Verify trial and pass expiry, a manual renewal, and account-scoped limits.
5. Test Razorpay capture, dismissal, callback loss, duplicate webhook delivery,
   invalid signature, pending capture and a full refund. Match the order ID,
   payment ID, amount, receipt, grant and revocation against provider records.
6. Exercise final-unit contention, worker interruption, failed publication,
   stale reservations, repeated analytics beacons, CSV/report permissions,
   date windows and socket expiry. Verify a failed job restores usage once.
   Confirm the expected TTL behavior using only disposable records.

## Production and rollback

- Take a database backup and verify recovery before enabling retention.
  Deploy workers first, then API and frontend. Coordinate analytics flags
  across worker and API after draining old beacons. Keep checkout off until
  the catalog, trial rollout, enforcement and webhook endpoint are verified.
- Set all three enforcement flags before enabling live checkout. Keep provider
  secrets server-side. Repeat the static check against the deployed settings.
  Review health, queue depth, dead letters, pending reservations, unexpected
  quota denials and unconfirmed payments after rollout.
- To stop new purchases, set RAZORPAY_CHECKOUT_ENABLED=false and restart the
  API. Keep verification and webhook processing available for in-flight orders.
  Reconcile unconfirmed payments by receipt before retrying. Preserve the
  ledger and issued grants. Publish a higher catalog revision for corrections.
  Rolling back application flags does not stop existing MongoDB TTL indexes.
