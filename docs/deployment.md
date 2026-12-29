# LeafRead deployment

For native update channels, the optional Web admin credentials, and rollback instructions, see [Mobile updates](mobile-updates.md). Deploying the Web server does not publish a mobile update.

Production origin: https://leafread.ai. Application source: `velobase/ai-read` (`prod`). Desired Kubernetes state: `velobase/gitops`, `apps/leafread/overlays/prod`; Argo CD application `leafread-prod`.

Build from the repository root. The Dockerfile installs Web and server dependencies with the root lockfile. Next.js serves the web UI and API and runs the Pi engine in that same process. The runtime image copies `apps/web/.next/standalone/` and starts `node apps/web/server.js`. The migration image uses the root `prisma/` directory. Expo keeps a separate install and build in `apps/mobile`.

## Network

Cloudflare proxies the apex and wildcard A records to the existing GCP shared TCP ingress. Full (strict) TLS validates the origin certificate. The existing GKE Nginx controller routes `leafread.ai` to a ClusterIP service and redirects `www` to the canonical apex. cert-manager renews the certificate for both names. No new public LoadBalancer or external node IP is needed. Private nodes continue using the existing Cloud NAT egress.

The application accepts only its configured `APP_ORIGIN`. Set `AUTH_URL` to the same canonical HTTPS origin: Auth.js route handlers otherwise derive OAuth callbacks from the standalone server’s internal host rather than the forwarded host headers. Ingress probes send that Host header. API responses are not cached; model responses stream without Nginx buffering. Book sync requests retain the application's 64 MiB limit. The pod NetworkPolicy permits DNS, Workload Identity, the private Cloud SQL endpoint and public HTTPS; it blocks other private destinations. Hosted AI endpoints cannot point to loopback. The platform supplies the AI endpoint, model and credentials through server environment variables. Users select reading language and may customize a translation prompt; no user API key is required or accepted.

## Public assets

The R2 bucket `leafread-assets-prod` serves `https://cdn.leafread.ai` directly. The apex domain continues to serve pages, API requests, support and privacy documents. R2 CORS permits GET and HEAD from `https://leafread.ai` with the Range header. The cache rule matches only the CDN hostname and follows each object's Cache-Control. The public development URL stays disabled.

A bucket-scoped object read/write credential lives in Kubernetes Secret `leafread-assets-r2`. Supply `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` only to the web process and publisher. The build, mobile clients and billing worker do not need these values.

The runtime image includes the exact static output used by the Next.js build. The Argo CD Sync job runs `node publish-assets.cjs` after migrations and before switching web. It publishes `_next/static`, versioned PDF.js assets, content-addressed fiction covers, the favicon and logo SVGs. It excludes source maps and server files. Hashed and versioned files are immutable for one year. Leave previous versions in the bucket for readers with open tabs. Stable icons have a five-minute lifetime.

Catalog uploads and draft covers stay private in GCS. Publishing a ready edition copies its verified cover to R2. Withdrawal removes it, with up to 60 seconds of cache lifetime. Downloads still check the published edition. The release job also syncs current covers. To repair after an interrupted publication, run the same job with `node publish-assets.cjs --covers-only --prune`. It only removes cover keys for unpublished editions under their book locks.

## Database and credentials

Keep Prisma CLI, Client and the PostgreSQL adapter on the same 7.10.1 release. The root npm overrides select patched versions of `effect` for Prisma config and `mysql2` for the CLI. Recheck both pins when updating Prisma. The [Prisma 8 PostgreSQL migration](https://www.prisma.io/docs/guides/upgrade-prisma-orm/postgresql) also changes the query API and migration tooling.

LeafRead uses its own `leafread` database on the existing private Cloud SQL PostgreSQL instance. `leafread_migrator` owns only this database and applies migrations; `leafread_app` has application DML privileges. Neither account can create databases or roles. PostgreSQL connections pass through a loopback Cloud SQL Auth Proxy sidecar using GKE Workload Identity. No database listener is exposed publicly by this deployment.

AI continuation and interactive fiction share one Pi Durable Harness in the web process. Use one serving replica, a direct or session-pooled connection and the vector extension in the existing database. The fiction schema migration creates `leaf_fiction` and grants `leafread_app` USAGE and CREATE there on the production `leafread` database. Custom roles need the same schema-local privileges. Chord creates its own tables and views under that role. Keep `public` and `leaf_fiction` in the same backup and restore them together.

A rolling update briefly overlaps two processes. The new process retries the exclusive writer lock in the background and resumes Pi when the old process releases it. AI continuation may be unavailable during handoff. The general readiness endpoint must allow the old pod to terminate. Check the fiction writer separately after handoff. For changes that require an incompatible database migration, drain the previous writer before applying it.

Kubernetes Secrets `leafread-runtime` and `leafread-migration` are provisioned outside Git in namespace `leafread-prod`. Runtime requires `DATABASE_URL`, `AUTH_SECRET`, `AUTH_GOOGLE_ID`, and `AUTH_GOOGLE_SECRET`. The production session secret differs from local development. Google OAuth registers `https://leafread.ai/api/auth/callback/google`; existing local callbacks remain supported. Never bake `.env` or runtime credentials into images.

The shared Cloud SQL instance's existing backup policy is not changed by this application release. It currently has automatic instance backups disabled. Before relying on this deployment as the sole copy of reading data, configure database backups; browser exports remain available. An image rollback does not roll back PostgreSQL or browser data.

## Release and rollback

1. Push application changes to `prod`. **Build LeafRead** builds the Next.js standalone runtime and a separate Prisma migration image from the same commit. Compilation includes TypeScript checking. No unit, integration or E2E tests run automatically.
2. Once the build succeeds, run **LeafRead GitOps release** in `velobase/gitops` with the full application commit SHA. The workflow resolves both immutable image digests and commits only the LeafRead overlay. GitHub authenticates through repository-and-branch-bound Workload Identity Federation; no personal GitHub token or GCP key file is stored in the app repository.
3. Argo CD applies configuration and the migration Sync hook before replacing the web pod. A failed migration prevents rollout. RollingUpdate keeps the existing ready pod until its replacement is ready.
4. Observe Argo CD health, deployment readiness and `https://leafread.ai/api/ready`. `/api/health` reports process liveness; `/api/ready` requires complete auth configuration and an accessible migrated database. Functional integration verification is performed by the user.

To roll back, promote a previous compatible application commit through the same GitOps workflow. Preserve Secrets, the Cloud SQL database and browser libraries. Schema compatibility must be reviewed before promoting an older image.

For the initial bootstrap only, register `argocd/leafread-prod-application.json` with Argo CD after provisioning namespace, credentials and Workload Identity. Subsequent app releases change GitOps state, not live Deployment image fields.

## Platform translation configuration

`AI_BASE_URL`, `AI_MODEL` and `AI_API_KEY` configure the platform service. Credentials stay on the server and are never returned to either client. `serverAIConfig` resolves those values with the authenticated user's `User.translationPrompt`. `PUT /api/account/ai` accepts only `translationPrompt`; `/api/config` returns public model metadata and readiness. Client-supplied providers and keys do not override the platform.

Existing AIConnection rows and encryption secrets remain intact as stored account data. The encryption key is also used by account credential lifecycle services and must be preserved. No paid model request is part of deployment validation.

## Public support identity

Use `leafread-support@googlegroups.com` for all public support links and the Google OAuth user-support and developer-contact fields. The shared contact constant is `apps/web/src/lib/contact.ts`. Group membership and conversations must remain private; users may send support emails without joining. Do not publish a personal email address in application pages, OAuth branding or Git commit metadata.

## Reading translation

Web and native readers ensure a persistent whole-book task on opening a book. Reading modes affect display only; changing pages, selecting Original or leaving does not cancel server execution. Both clients show saved progress and complete paragraphs. Deployment validation does not issue model requests.

The runtime registers the persistent translation worker alongside the catalog worker in Next.js instrumentation. Task state, leases, checkpoints and results use the existing PostgreSQL translation tables. `POST /api/translations` ensures or retries account-owned book tasks; `GET /api/translations` reads progress and saved complete paragraphs. Browser disconnection and app backgrounding do not stop execution. Preserve existing tables, migrations, editions, checkpoints and user translations. No new Redis service or queue infrastructure is required. See [persistent book translation](chapter-translations.md).

## Administrator media

Use `/admin/assets` to publish public images, audio and video up to 30 MiB each. A signed-in administrator sends a file to the application, which detects its binary format and writes only accepted media to `media/<sha256>.<extension>` in R2. The service returns the CDN URL. Repeated uploads of the same bytes share a URL. Removing a file affects every use of that URL, with up to 60 seconds of cached visibility. The media page cannot delete build artifacts, catalog objects or private uploads.
