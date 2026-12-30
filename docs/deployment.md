# LeafRead deployment

For native update channels, the optional Web admin credentials, and rollback instructions, see [Mobile updates](mobile-updates.md). Deploying the Web server does not publish a mobile update.

Production origin: https://leafread.ai. Application source: `velobase/ai-read` (`prod`). Desired Kubernetes state: `velobase/gitops`, `apps/leafread/overlays/prod`; Argo CD application `leafread-prod`.

Build from the repository root. The Dockerfile installs Web and server dependencies with the root lockfile. Next.js serves the web UI and API and runs the story worker in the same process. The runtime image copies `apps/web/.next/standalone/` and starts `node apps/web/server.js`. The migration image uses the root `prisma/` directory. Expo keeps a separate install and build in `apps/mobile`.

## Network

Cloudflare proxies the apex and wildcard A records to the existing GCP shared TCP ingress. Full (strict) TLS validates the origin certificate. The existing GKE Nginx controller routes `leafread.ai` to a ClusterIP service and redirects `www` to the canonical apex. cert-manager renews the certificate for both names. No new public LoadBalancer or external node IP is needed. Private nodes continue using the existing Cloud NAT egress.

The application accepts only its configured `APP_ORIGIN`. Set `AUTH_URL` to the same canonical HTTPS origin: Auth.js route handlers otherwise derive OAuth callbacks from the standalone server’s internal host rather than the forwarded host headers. Ingress probes send that Host header. API responses are not cached; model responses stream without Nginx buffering. Book sync requests retain the application's 64 MiB limit. The pod NetworkPolicy permits DNS, Workload Identity, the private Cloud SQL endpoint and public HTTPS; it blocks other private destinations. Hosted AI endpoints cannot point to loopback. The server selects the provider and handles credentials. Readers can choose a language and edit translation instructions.

## Public assets

The R2 bucket `leafread-assets-prod` serves `https://cdn.leafread.ai` directly. The apex domain continues to serve pages, API requests, support and privacy documents. R2 CORS permits GET and HEAD from `https://leafread.ai` with the Range header. The cache rule matches only the CDN hostname and follows each object's Cache-Control. The public development URL stays disabled.

A bucket-scoped object read/write credential lives in Kubernetes Secret `leafread-assets-r2`. Supply `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` only to the web process and publisher. The build, mobile clients and billing worker do not need these values.

The runtime image includes the exact static output used by the Next.js build. The Argo CD Sync job runs `node publish-assets.cjs` after migrations and before switching web. It publishes `_next/static`, versioned PDF.js assets, content-addressed fiction covers, the favicon and logo SVGs. It excludes source maps and server files. Hashed and versioned files are immutable for one year. Leave previous versions in the bucket for readers with open tabs. Stable icons have a five-minute lifetime.

Catalog uploads and draft covers stay private in GCS. Publishing a ready edition copies its verified cover to R2. Withdrawal removes it, with up to 60 seconds of cache lifetime. Downloads still check the published edition. The release job also syncs current covers. To repair after an interrupted publication, run the same job with `node publish-assets.cjs --covers-only --prune`. It only removes cover keys for unpublished editions under their book locks.

## Database and credentials

Keep Prisma CLI, Client and the PostgreSQL adapter on the same 7.10.1 release. The root npm overrides select patched versions of `effect` for Prisma config and `mysql2` for the CLI. Recheck both pins when updating Prisma. The [Prisma 8 PostgreSQL migration](https://www.prisma.io/docs/guides/upgrade-prisma-orm/postgresql) also changes the query API and migration tooling.

LeafRead uses its own `leafread` database on the existing private Cloud SQL PostgreSQL instance. `leafread_migrator` owns only this database and applies migrations; `leafread_app` has application DML privileges. Neither account can create databases or roles. PostgreSQL connections pass through a loopback Cloud SQL Auth Proxy sidecar using GKE Workload Identity. No database listener is exposed publicly by this deployment.

Kubernetes Secrets `leafread-runtime` and `leafread-migration` are provisioned outside Git in namespace `leafread-prod`. Runtime requires `DATABASE_URL`, `AUTH_SECRET`, `AUTH_GOOGLE_ID`, and `AUTH_GOOGLE_SECRET`. The production session secret differs from local development. Google OAuth registers `https://leafread.ai/api/auth/callback/google`; existing local callbacks remain supported. Never bake `.env` or runtime credentials into images.

The shared Cloud SQL instance's existing backup policy is not changed by this application release. It currently has automatic instance backups disabled. Before relying on this deployment as the sole copy of reading data, configure database backups; browser exports remain available. An image rollback does not roll back PostgreSQL or browser data.

### LIF email sign-in

[Sign-in settings](https://leafread.ai/admin/authentication) has separate controls for Android sign-in, Web and iOS sign-in, and email linking across all platforms. Migration `20261231006300_android_email_login` enables Android sign-in on the `leafread` database and leaves the other settings unchanged. Email sign-in covers registration and both store review accounts. Email linking lets signed-in users verify an additional way to sign in. Disabling a switch retires outstanding codes for that operation and preserves existing sessions and linked addresses.

The production key is stored in Secret Manager as `leafread-resend-api-key`. The Web deployment reads `RESEND_API_KEY` and `AUTH_EMAIL_FROM` (`LIF <login@leafread.ai>`) from the `leafread-runtime` Secret in `leafread-prod`. Rotation requires updating the Kubernetes Secret from the chosen Secret Manager version and rolling out the Web deployment. The two stores are independent. Keep raw credentials out of Git and command arguments.

Apply `20261231003000_email_login` to a database initialized from the current baseline before switching web traffic. When email sign-in is configured, readiness checks access to `email_challenge`. The ingress must supply the visitor IP and overwrite client-provided IP headers. Both mobile platforms need a new binary for native code exchange.

## Prisma baseline

The single `initial` migration defines the application schema for a fresh PostgreSQL database with pgvector. **Do not run `prisma migrate deploy` or the migration image directly against a database with the earlier migration history.** Provision an empty application database for the first deployment. Normal releases can apply subsequent migrations to databases already initialized from this baseline.

Use a direct PostgreSQL connection in `DATABASE_URL`. For local development, run `npm run db:migrate` on the empty database, then `npm run dev`. The local database role must be able to create schemas because the server initializes Workflow storage on startup.

For production, run the [Dockerfile migration image](../Dockerfile) with the database owner. It runs [`node scripts/migrate-workflow.mjs`](../scripts/migrate-workflow.mjs) before `prisma migrate deploy`. The script creates Workflow and Graphile Worker storage and grants the application role the required schema, table, sequence and function access and queue policies. On the `leafread` database the runtime role defaults to `leafread_app`. Set `BYPAGE_WORKFLOW_RUNTIME_ROLE` on the migration job for a different application role. Use a database without an existing `pgboss` schema.

## Workflow runtime

[Next.js instrumentation](../apps/web/src/instrumentation.ts) registers [Workflow 5 Postgres World](../apps/web/src/lib/server/story-worker.ts) and awaits `world.start()` when the database is configured. The production runtime image sets `BYPAGE_WORKFLOW_MIGRATED=1` to skip schema initialization after the migration job. The application role needs no additional DDL privileges. Leave the flag unset locally for automatic Workflow initialization. Back up Workflow storage and business tables together.

By default each web process consumes jobs. Set `WORKFLOW_POSTGRES_WORKER_CONCURRENCY` to tune per-process concurrency. Set `WORKFLOW_POSTGRES_SKIP_WORKERS=1` only on processes that should enqueue without consuming, leaving a compatible worker running against the same database. Allow loopback access to the Next.js port. Keep `/.well-known/workflow/` private at ingress. The worker sends authenticated local POSTs to `/.well-known/workflow/v1/flow`. Readers continue to use `/api/continuations` over NDJSON.

## Release and rollback

1. Push application changes to `prod`. **Build LeafRead** builds the Next.js standalone runtime and a separate Prisma migration image from the same commit. Compilation includes TypeScript checking. No unit, integration or E2E tests run automatically.
2. Once the build succeeds, run **LeafRead GitOps release** in `velobase/gitops` with the full application commit SHA. The workflow resolves both immutable image digests and commits only the LeafRead overlay. GitHub authenticates through repository-and-branch-bound Workload Identity Federation; no personal GitHub token or GCP key file is stored in the app repository.
3. Argo CD applies configuration and the migration Sync hook before replacing the web pod. A failed migration prevents rollout. RollingUpdate keeps the existing ready pod until its replacement is ready.
4. Observe Argo CD health, deployment readiness and `https://leafread.ai/api/ready`. `/api/health` reports process liveness; `/api/ready` requires complete auth configuration and an accessible migrated database. Functional integration verification is performed by the user.

To roll back, promote a previous compatible application commit through the same GitOps workflow. Preserve Secrets, the Cloud SQL database and browser libraries. Schema compatibility must be reviewed before promoting an older image.

For the initial bootstrap only, register `argocd/leafread-prod-application.json` with Argo CD after provisioning namespace, credentials and Workload Identity. Subsequent app releases change GitOps state, not live Deployment image fields.

## Platform AI

Vercel AI SDK 7 uses an OpenAI-compatible service for the platform defaults. Set `AI_BASE_URL`, `AI_MODEL` and `AI_API_KEY` on the server. The URL and model seed missing `reading` and `fiction` rows in `AiModel`. Update model IDs and generation parameters in the database after initialization. The trusted URL must match the credential's server configuration. Optional role rows include `fiction-memory`, `fiction-initiative` and `fiction-embedding`. Configure `OPENROUTER_API_KEY` for embeddings if the platform credential does not target OpenRouter.

For mobile DeepSeek, set `VERTEX_AI_PROJECT_ID` (or `GOOGLE_VERTEX_PROJECT`) and give the runtime identity access to the selected Vertex AI MaaS model in the global location. The server uses `@ai-sdk/google-vertex/maas` with Google Application Default Credentials. The project indicator in `/admin/billing` shows configuration only. See [mobile AI pricing](billing-payments.md#移动端-ai) for per-platform routing, access and rates.

`PUT /api/account/ai` accepts only `translationPrompt`, stored on `User`. Keep existing account records and encryption secrets for credential lifecycle operations. No provider credentials are returned to clients. Deployment validation does not issue paid model requests.

## Public support identity

Use `leafread-support@googlegroups.com` for all public support links and the Google OAuth user-support and developer-contact fields. The shared contact constant is `apps/web/src/lib/contact.ts`. Group membership and conversations must remain private; users may send support emails without joining. Do not publish a personal email address in application pages, OAuth branding or Git commit metadata.

## Reading translation

Signed-in Web and native readers queue the current chapter and the next one. With [free mobile AI](billing-payments.md#移动端-ai) enabled, guests can translate a single chapter for one of their 20 daily AI uses. Visible paragraphs may be translated immediately. Each new or retried chapter stores the requesting platform for background model selection and billing.

The runtime registers the persistent translation worker alongside the catalog worker in Next.js instrumentation. Task state, leases, checkpoints and results use the existing PostgreSQL translation tables. `POST /api/translations` ensures or retries account-owned book tasks; `GET /api/translations` reads progress and saved complete paragraphs. Browser disconnection and app backgrounding do not stop execution. No new Redis service or queue infrastructure is required. See [persistent book translation](chapter-translations.md).

## Administrator media

Use `/admin/assets` to publish public images, audio and video up to 30 MiB each. A signed-in administrator sends a file to the application, which detects its binary format and writes only accepted media to `media/<sha256>.<extension>` in R2. The service returns the CDN URL. Repeated uploads of the same bytes share a URL. Removing a file affects every use of that URL, with up to 60 seconds of cached visibility. The media page cannot delete build artifacts, catalog objects or private uploads.
