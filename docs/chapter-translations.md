# Persistent book translation

Signed-in readers can resume the same translation edition and progress across Web, iOS and Android. On a platform with [free mobile AI](billing-payments.md#移动端-ai) enabled, guests can request a single chapter without signing in. Each chapter counts once toward the local guest ID’s shared allowance of 20 AI uses per day. Background batches and retries of the same operation add no uses. Signed-in readers are exempt from this guest limit. Original, Bilingual and Translation only are display choices: switching modes, turning pages, closing a browser tab or backgrounding the app never cancels the task. Equivalent source and target languages need no translation.

## Reading flow

```text
Open book → ensure the existing task → show saved text and overall progress
  ├─ Turn page → update priority of pending content; in-flight work continues
  ├─ Leave → worker continues and saves results
  └─ Return → restore reading position; fetch current results and progress
Complete → hide the progress indicator
```

There is no preparation page, start/pause button, or current-page/whole-book choice. Completed paragraphs become readable while the rest of the book is still translating. Existing layout anchoring and exact note/bookmark references remain in use. A retry action is shown only for a failed task. Offline readers retain locally saved text; reconnecting refreshes server progress.

## Ownership and persistence

`POST /api/translations` ensures or retries a task using the reader identity, canonical book source and target language. Reopening the same source/language reuses its task. `GET /api/translations` supplies progress and complete paragraph results, including those in a partially finished chapter. For signed-in readers, an ensure request queues the current and following chapters. The visible-paragraph request also translates missing text immediately. The server records the initiating platform on newly queued or retried chapters, preserving it during reprioritization and recovery. Background and foreground batches use the [platform model and pricing rules](billing-payments.md#移动端-ai) in effect when each request starts.

The worker uses the existing PostgreSQL translation edition/chapter records, leases and checkpoints. It batches short paragraphs, checkpoints long paragraphs and publishes only complete paragraphs. Progress counts completed paragraphs across the whole book. A server restart recovers unfinished work after lease expiry. Claims and writes are fenced so overlapping workers cannot publish conflicting results. Transient failures receive bounded retries, with persistent failures exposed for explicit retry.

The platform supplies model credentials. Request content, results, durations and complete exceptions are recorded in protected server logs with task/chapter/request correlation. Credentials do not enter client state or log payloads.

Existing books, translation results, note references, reading positions and local recovery data remain intact. Client-side generation queues and streaming translation endpoints are removed. Local stores now serve saved reading content rather than executing translation work.

## Verification boundary

Type checking and production compilation can validate the implementation without calling the paid model. End-to-end reading, device backgrounding and actual provider output require user verification. Historical release notes describe the earlier implementation and are not evidence for this rewrite.
