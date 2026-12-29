# Contributing to AI Read

Contributions should make reading across languages easier while keeping source evidence visible and the user's library under their control.

Open an issue for larger changes so the scope can be discussed. For a small fix, a focused pull request with a clear problem statement and behavior change is welcome.

From the repository root, run `npm ci` and `npm run dev`. The Next.js app in `apps/web` hosts the API and consumes story jobs using [Workflow with PostgreSQL](docs/deployment.md#workflow-runtime). Both apps import shared reading logic from `reading/` and HTTP clients from `api-client/`. Keep `fiction/` and database access on the server. The Expo app in `apps/mobile` uses its own lockfile. Run `npm run mobile:install` when working on the native app.

Use `npm run typecheck` for the web app and `npm run mobile:typecheck` for the native app. `npm run build` packages the web app. State exactly what you verified and what remains unverified in the pull request. Do not claim live provider behavior without actually verifying it.

Keep imported books, personal notes, model credentials, and `.env` files out of commits. Use original or appropriately licensed fixtures. Preserve dependency license notices. Do not add analytics or remote library storage without explicit product discussion.

Changes to parsing or citation IDs should account for existing saved positions, notes, and translations. Changes to storage require an IndexedDB migration. UI work should support keyboard navigation, narrow screens, and the paper/night themes.

Contributions are provided under the project's MIT license. Third-party assets must have compatible, documented licenses.
