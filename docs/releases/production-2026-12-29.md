# Production release · 29 December 2026

The tag `production-2026-12-29` identifies the application and build profile that reproduce the open Production release. The earlier pause and the open release used the same application. The Worker received a different value for `BOOK_PREPARATION_PAUSED`. Regular deployments do not automatically pause uploads.

## Scope

- Billing through 050, automatic chat reservations in 051, and the dedicated Production variant of 053 cover the account-funded flow. The production migration is in [the rollout directory](../../sql/_rollout/053_book_preparation_production.sql). Existing installations require no repeat migration for this tag.
- The chat client selects relevant passages. Book Analysis prepares a private index, settles one charge and can reuse an already delivered edition. See the [credit model](../../CREDIT_MODEL.md).
- Staging retains the 054 and 055 cost experiments. Their scripts are restricted to the sandbox. The Production configuration omits those flags. The 052 prototype is not a prerequisite.
- The deployment uses the separate Production profile. Staging and Production have independent credentials, price references, database environments, rate limits and retrieval counters.
- Operators can pause new preparations during maintenance without interrupting settlement or access to completed books. Keep the release flag and counter intact. A missing open flag or invalid limits keep new preparations paused in Production.

## Reproduce the release without uploading

Use Node 22.22.0 and npm 10.9.4. Provision the separately archived dependency lockfile and 31 landing media files first. The [input manifest](production-2026-12-29-inputs.sha256) lists each path and digest. These inputs follow the project's existing Git exclusions. Run the following commands in a clean checkout with access to the matching dependencies and no development secrets.

```sh
sha256sum --check docs/releases/production-2026-12-29-inputs.sha256
npm ci --ignore-scripts
npm run test:book-production
npm run deploy:production -- --dry-run --outdir .wrangler/verify-release
sha256sum .wrangler/verify-release/index.js
(cd .wrangler/book-053-dist && find . -type f -printf '%P\0' | LC_ALL=C sort -z | xargs -0 sha256sum) | sha256sum
```

| Input or output | SHA-256 |
| --- | --- |
| Production profile | `a19f08d58cf85e46b6ba42fe22e93208e6553e08ce60318595a18fc1a4449da7` |
| Worker module | `9ae041e63e359100b80dfffae7c658641565ec1b77f0cc421ea6cc7d072f4995` |
| 1,093 frontend assets, sorted file checksums | `8d9d64ed4b466c238bf9e9ea313039d9c7618effb387166e26ffb1c0bb2af68e` |

The profile, build scripts and offline checks are included in Git. The archive excludes account-specific operator inputs, local credentials, raw test logs and captured books. The audit templates use synthetic account identifiers. Replace those identifiers only in a private copy when investigating an authorized account.

Use the named npm deployment scripts for the appropriate environment. The unnamed top-level Wrangler configuration is an older baseline. Any real production change needs a separate rollout decision.
