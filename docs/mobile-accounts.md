# Native account connection

Profile shows Apple and Google buttons and a small email sign-in link when enabled. The same provider identity opens the same account on the web, iOS and Android. On iOS and Android, [free AI](billing-payments.md#移动端-ai) allows guest access when enabled for that platform. The local guest ID has a shared daily allowance of 20 uses. Each question, explanation, chapter translation or story turn counts once, including in-book continuations. Opening a save, background steps and retries of the same action add no uses. Signing in removes this guest limit. Separate approval enables sync of account books, reading progress, notes and bookmarks. Neither action uploads device books automatically.

The App starts with the existing device library. The account screen offers explicit library authorization/opening and a return to device storage. Account databases and attachments are scoped by canonical server origin plus stable user ID; the device database is preserved. This is implemented functionality, with real account authorization, sync round trips and multi-account switching still awaiting runtime verification. The [native sync design](native-sync-design.md) details the storage, outbox, recovery and verification boundaries.

## Platform sign-in

The [email code flow](authentication.md#邮箱验证码) uses the same account and session records. The native module exchanges the code and stores the resulting credential in the iOS Keychain or Android Keystore-backed session store. It grants only `account_ai`. Existing Apple and Google users can enable email sign-in in account settings. Release a new native build for each platform because the authentication module has changed.

iOS uses AuthenticationServices for Apple and the Google Sign-In SDK for Google. The server checks the provider token, audience, nonce, PKCE challenge and Google authorized party before creating a mobile session. The app saves that session in the local, non-synchronizing Keychain.

Android uses the system browser and the existing Auth.js callbacks for both providers. Google Play Services and a separate Android OAuth client are unnecessary.

1. The Android module creates independent 32-byte random values for the PKCE verifier and state. It opens `/android-login` in a browser Custom Tab with the provider, state and S256 challenge. The verifier stays in memory in the app.
2. Auth.js signs the reader in when necessary. The confirmation page shows the account and initial scope. The reader can sign out of the browser and switch accounts. Confirming sends a same-origin POST to `/api/mobile/v1/auth/android/authorize`. The server checks the web session, displayed user and linked provider. It returns a two-minute encrypted grant bound to the origin, web session, user, provider, challenge and state.
3. The return link targets package `ai.leafread.app` at `ai.leafread.app.auth://signin/complete`. Only the dedicated callback activity handles it. It requires a matching in-memory request and one value each for state and code. Closing the browser cancels the request. If Android kills the process, start a new sign-in.
4. The native module posts the grant, provider, state and verifier to `/api/mobile/v1/auth/android/token`. The server verifies the grant and PKCE, rechecks the issuing web session under the account lock and consumes the grant ID in `NativeAuthUse` in the transaction that creates the mobile session.
5. Android encrypts the session with an AES-GCM key held in Android Keystore and writes it atomically under `noBackupFilesDir`. The browser never receives the mobile token. Android sign-out clears the local session and key, then requests server revocation. The browser session remains independent.

## Mobile sessions

Mobile sessions have `kind=mobile`, an exact origin and an initial `account_ai` permission. The server assigns iOS or Android when issuing a session and uses this value for [model selection and billing](billing-payments.md#移动端-ai). Sessions with an unknown platform require a new sign-in. The database holds a hash of the bearer token. The JS account store receives public identity fields. Only the request-scoped header function returns an authorization header, conditional on matching the origin and expected session ID. Native credential requests disable redirects and cookies. The web device list can revoke a mobile session.

On foregrounding, `/api/mobile/v1/auth/native/refresh` checks the existing credential and renews it for up to 30 days, with a maximum of 180 days from initial sign-in. An expired or revoked session requires a fresh sign-in. Both platforms use `DELETE /api/mobile/v1/auth/native/session` for sign-out.

## Library permission and v2 discovery

The separate in-app confirmation calls `POST /api/mobile/v1/auth/native/library` with the active user ID and grants `account_ai` plus `library_sync` for reading, adding, updating and deleting account books, progress, notes and bookmarks. Copying device books requires another explicit action. Independent translation, AI-history and preference sync are not included. Deleting an account book also tombstones its associated cloud records, including saved translations and conversations, and pauses its translation jobs; this consequence is disclosed before confirmation.

`/api/mobile/v2/config` returns version 2, the four supported entities and the current session's permissions. The native panel checks support and requests consent. Protected requests require `library_sync` and the exact account-identity header. The v1 capability remains `nativeAccountSync: false` for old clients. An old native build without the library-auth capability cannot start the new grant flow. See the [native sync protocol](native-sync-protocol.md).

The App's account-library path now includes immutable storage handles, lease-bound switching, a transactional outbox, CAS acknowledgements and local conflict/deletion recovery. Initial remote books and progress are applied together. Local edits and their pending mutations commit together; late responses cannot clear newer edits. Web shelf fields are preserved, and ordinary progress/group changes send metadata without repeatedly transferring the entire book. Automatic sync is foreground work on the available library screen; the account panel also provides status and explicit retry.

A separate per-book confirmation copies selected device content into the account library while retaining device originals. Books, progress, notes, bookmarks and group membership can synchronize. Saved translations are copied to the local account cache only; original PDF files, AI history and translation drafts are not copied. No independent translation, history or preference endpoint is enabled by this consent.

Recovery copies retain the complete pre-conflict/deletion local book data, including private drafts/history and pending mutations, without removing account PDF originals. The account panel offers an importable reading-pack export and a full recovery-archive export. Export does not recreate a cloud book; the full archive is not a portable reading pack. PDF original bytes remain local and are not embedded in those exports.

## Identity and cancellation

The native account adapter owns a synchronous revision. Changing origin, signing in/out or receiving a current session's 401 invalidates that revision and cancels registered requests. Each stream checks its captured revision after awaits and after reader cleanup. A translation batch also captures the revision, so it cannot resume under another account. Late replies and 401s from an old identity cannot clear the new session. Clearing a stored session additionally takes the expected session ID.

When account identity changes or its library permission is lost, account content is blocked and the host returns to the device library after its local flush boundary. Account databases and attachments are retained. A switch prepares its destination, flushes the old reader, then revokes the old lease and remounts the library tree; delayed writes remain bound to their original handle.

Signing out removes the local credential before trying remote revocation. If the server cannot be reached, the app reports that local sign-out succeeded and explains that the Web device list can revoke the remote session. An offline session verification preserves local reading and cached identity but does not claim that the server verified it.

## Deployment and local development

Deploy the Android page and both Android endpoints together. They use the existing Auth.js credentials, `AUTH_SECRET`, canonical `APP_ORIGIN`, Session and NativeAuthUse tables. No new redirect URI registration or database migration is required for Android. Release builds use `https://leafread.ai`. The Android credential module accepts only that origin. A native rebuild picks up the Android callback activity declared in the local Expo module manifest.

## Verification boundaries

Earlier account-connection compilation and focused simulator observations are recorded in [mobile verification](mobile-verification.md). This increment has not established real account authorization, an account-library round trip, or isolation across multiple real accounts. Existing device data remains in `bypage-v1.db`; the implementation does not migrate or automatically upload it. The earlier permission migration ran on the confirmed local database with empty user/session/grant tables, so it is not evidence of real legacy-token behavior.

The connected App paths described here reflect source implementation. Builds, static review and device-only simulator observations do not prove the account workflows. The main verification log records completed observations separately. No unit, integration or end-to-end automated tests were added or run. Full saved-translation, AI-history and preference sync remain future work requiring separate contracts and consent.


Recovery copies can now be restored into an independent device book. Complete recovery JSON is accepted by Import with a dedicated preview and never replays sync operations. Original PDF bytes are copied only during internal account recovery when available; exported JSON does not contain them. Compatible AI history/drafts retain their original identity, while incompatible rows remain in the source archive and are reported as skipped. Repeating the same restore preserves the existing recovered copy. See [the recovery design](native-sync-design.md#recovery-and-explicit-copying) for limits.

## Historical observations

### Profile verification — 2026-10-23

- Web and mobile TypeScript checks passed; the production iOS JavaScript export and an iOS simulator native build passed. No automated test suite or paid model request was run.
- Manually clicked the rebuilt app on the iPhone 17 Pro Max simulator: Profile displayed the Google button and preserved device reading statistics; the button opened the iOS authentication sheet and reached `accounts.google.com` directly. Cancelling returned to Profile with the sign-in button usable and no error message.
- Manually opened Settings and confirmed that the service-address field and connection controls were gone. Static review also confirmed their removal from Account and the assistant.
- This simulator build used the compile-time loopback development backend at `127.0.0.1:4173` to exercise the new authorization pages. Release builds remain pinned to `https://leafread.ai`.
- No Google credentials were entered. Completed account authentication, signed-in Profile, logout and real library sync still require a user-authenticated session. This work has not been deployed to production or uploaded to TestFlight.
