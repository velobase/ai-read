# ByPage document inbox

An Expo local module for opening books on iOS and Android. The app lists pending items and explicitly opens the existing import preview. Only the user can confirm adding a book to the library.

- `listPending()` returns `{ id, name, uri, size, createdAt }[]`, oldest first. `createdAt` is Unix milliseconds and `uri` is exclusively an app-owned copy.
- `addListener('inboxChanged', callback)` signals an incoming item, an incoming error, or a dismissal. Subscribe before listing, and list again on foreground. Events contain no paths.
- `takeError()` consumes the most recent incoming error: `limit`, `unsupported`, or `read`. Errors are bounded in memory; pending documents are persisted.
- `dismiss(id)` removes only that UUID's inbox copy. The caller decides when import succeeded or the user explicitly removed an item. Closing a preview need not dismiss it.

Limits are 30 MiB per book, 50 MiB per JSON file, 5 items, and 150 MiB in total. A full inbox rejects the new item without evicting an existing one.

Android handles VIEW, SEND and SEND_MULTIPLE content URIs at launch and on new intents. It copies the granted content to a private inbox on a serial worker. No broad storage permission is needed. Duplicate deliveries are suppressed while copying and briefly after completion.

On iOS only file URLs with PDF, EPUB, TXT, or JSON extensions are admitted. Copies are coordinated off the main thread while security-scoped access is held. The original source is never modified or removed. The stream uses a 64 KiB buffer, rejects symlink leaves and non-regular files, and checks the byte limit before every write.

Each item is staged in a UUID directory under Application Support, with protected files excluded from backups. Metadata is written last and the directory is atomically renamed before publication. Completed staging items can be recovered after interruption; incomplete staging copies can be removed. Committed items do not expire. The originating URL is not persisted. In-flight URL-digest deduplication and a three-second content fingerprint (name, type, size and streamed SHA-256) suppress duplicate launch/open callbacks, including provider URLs that differ, while allowing later explicit imports. Fingerprints remain in memory only.

`ByPageDocumentsAppDelegateSubscriber` handles both legacy launch options and open-URL callbacks. The Expo SDK 58 template generates a `SceneDelegate` that inherits from `ExpoAppSceneDelegate`. It forwards cold scene connection URLs and warm URL contexts to the latter callback. This persists the copy before any JavaScript listener is required. No generated AppDelegate changes are needed. Expo may separately expose a launch URL through its generic React Native Linking machinery; this module and the app's import path do not consume it or send it across this bridge.

Document types and Android intent filters live in `app.config.js`. Both platforms require the module in the native build. Changes to these declarations require a new binary.
