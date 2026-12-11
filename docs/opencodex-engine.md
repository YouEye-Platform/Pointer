# OpenCodex engine integration

Pointer retains ownership of user identity, model catalog presentation, groups,
instances, inference keys and managed application lifecycle. OpenCodex supplies
provider authentication, upstream routing and protocol execution. The engine
dependency is pinned to an exact release; updates require integration acceptance.

## Process and storage boundary

OpenCodex has process-global caches and file-backed configuration. Independent
owners must not share one mutable configuration or credential home. Pointer
starts owner-scoped engine processes with private state and loopback listeners.
No client chooses an engine address or filesystem path. Pointer authenticates
the instance key and resolves ownership before selecting an engine.

PostgreSQL remains authoritative for Pointer product records. OpenCodex owns its
private engine configuration, account tokens, continuation state and SQLite
coordination files. Provider refresh must have one writer. Backups must retain
both stores and their binding records. Private files are never returned by a
browser API or included in source/build artifacts.

Local coding-client configuration injection and automatic package updates are
disabled for managed engine processes. They must not inspect or change the
operator's native client homes. Engine versions are upgraded by Pointer's
deployment process, not independently by a background updater.

## Request boundary

The integration passes Responses, Chat and Messages bodies to the engine
without running Pointer's general-purpose protocol translation first. Public
model names resolve to an owner-authorized upstream selector. Responses stream
incrementally with cancellation and correlation preserved. Instance credentials
and host assertions are never forwarded to an upstream provider.

Google-compatible generation uses a dedicated ingress adapter because Google
upstream support does not establish a Google incoming API. The adapter converts
Gemini requests to Responses and emits Gemini JSON or incremental SSE. It holds
only active tool arguments while streaming. Gemini token counting uses the
engine's Messages token estimate and marks it with
`x-pointer-token-count-source: estimated`. Provider-native Google token counting,
embeddings and the broader Gemini multimodal matrix remain required acceptance work.

Response continuation handles are authenticated for one owner and instance.
Rotating an instance key retains that scope; another instance cannot reuse a
handle. The signing secret must survive backup/restore. Provider-visible cache
keys are also scoped to the instance. Neither boundary replaces Pointer's live
key, owner, group and managed-installation authorization. Embedded Claude
`ocx-route` overrides cannot bypass group routing. Responses conversation IDs,
stream IDs and stored item references are rejected until their instance ownership
can be verified; callers can use the scoped `previous_response_id` path.

The `/api/connections/providers/:name/compatibility` GET/PUT operation exposes
`supportsResponsesCustomTools` as a boolean or null (upstream default). Set it
to false for Responses endpoints that reject custom tools: OpenCodex then owns
custom-to-function translation and response restoration. Pointer uses upstream's
secret-free provider editor with its baseline conflict check, preserving stored
credentials and unrelated settings. It does not rewrite protocol payloads or
invent native client catalog enum values.

The `/api/connections` management surface exposes an explicit subset of upstream
account/provider/pool operations. It excludes arbitrary config writes, coding
client integration, native credential import and credential export. ChatGPT
sign-in uses the upstream device flow. Engine listeners remain private; upstream
loopback inference admission does not enforce Pointer's tenant boundaries.

`POST /api/connections/sync` projects non-secret provider/model inventory into
PostgreSQL, including a stable account binding and exact upstream selector.
Models without enough identity evidence retain separate provider-scoped routes;
engine discovery alone never establishes a shared canonical identity.

Providers shows the full upstream model inventory. Pointer groups are the only
app model-selection boundary. Synchronization clears OpenCodex's initial
visibility gate through its supported atomic operation; no second enable/disable
UI is exposed. Provider account disabling remains separate from model selection.
Unidentified engine models retain exact provider-scoped route identities rather
than disappearing or being merged without evidence. Reference-catalog refresh
loads public metadata for the full model list; a source failure retains the
previous snapshot and reports a warning. Labels preserve explicit
provider/operator names and otherwise format recognized family spellings for
display; upstream selectors and version suffixes remain unchanged. Such fallback
labels are presentation, not additional model identity/capability evidence.

## Image, speech and video models

Each discovered model has a kind (`chat`, `image`, `speech`, `video` or `tts`),
kept in its `raw_metadata` with no schema change. The kind comes from a
transcription or text-to-speech model name (the engine's transcription models,
`whisper`, `tts`, `kokoro`), else the reference catalog's output modalities (any
text output is `chat`, so `gpt-5-image` stays a chat model), else the engine's
image and video model name families, else the provider manifest; anything else
is `chat`. `/v1/models` and the
catalog API report it; chat routes, the `default`/`utility` aliases and routing
rules take chat models only. Speech means transcription. Text-to-speech
models have their own kind, `tts`: listed and shown, but not served yet, since
the engine has no `/v1/audio/speech`; every route refuses them.

Pointer relays `POST /v1/images/generations`, `POST /v1/images/edits`,
`POST /v1/audio/transcriptions`, `POST /v1/videos` and
`GET /v1/videos/{id}[/content]` to the engine after the same key, group and
kind checks as chat. The engine sends image and transcription jobs only through
a ChatGPT sign-in (`openai`) or an OpenAI API key (`openai-apikey`), and picks
between them itself: while the ChatGPT connection is on, every such job goes
through it, and the API key is used only when that connection is off. The
ChatGPT connection is the engine's default provider, which it refuses to pause,
so on an ordinary instance these jobs go through the ChatGPT sign-in and an
image or transcription model from an OpenAI API key cannot be used. A request
cannot name the connection, so Pointer relays such a job only when the key's
group offers the model through the connection the engine will use, and records
usage against it. When the ChatGPT sign-in cannot serve an image generation (no
account signed in, every account cooling down or signed out) and a Google
Antigravity connection is on, the engine makes the image there instead; usage
is still recorded against the ChatGPT connection. Its
`images.provider` setting for another endpoint exists only in its configuration
file, not in the management API, so Pointer does not use it and refuses such a
request with `media_connection_unsupported`. Video jobs go to any connection
whose provider has `videoApi: "openai"`, with the model named
`<connection>/<model>`. The engine keeps image and video generation models out
of discovery; they are added as custom models of a connection.

The engine seals each video job id (`video_ocx_…`) to the principal that made
it. Engines listen on loopback only, so that principal is the same across
engine restarts and a job can still be read after one. Pointer gives the
caller its own handle (`video_ptr_…`), signed for one owner and instance like a
continuation handle, and refuses any other.

## Product controls

Provider detail screens expose upstream account/key selection, labels, removal,
reauthentication and supported pause/cooldown controls. Pool settings come from
that provider's supported settings list; missing quota or balance remains unknown.
Connection probes test the engine's supported discovery endpoint, not inference.
Provider statistics and request diagnostics report measured usage, routing attempts,
cache/reasoning detail and incomplete price coverage. API price estimates do not
represent subscription billing.

Provider model controls expose upstream validated model names, context-window
overrides, price overlays and custom endpoint model inventory. Adding an inventory
entry does not grant an app access; it must still be selected in its Pointer group.
The native OpenAI lane retains its own context configuration restrictions.

Usage records retain the Pointer request ID and allowlisted upstream error codes.
HTTP 200 followed by an SSE error remains a failed inference; a missing terminal
event is recorded as `incomplete_stream`. Provider error messages and arbitrary
payloads are excluded from this diagnostic projection. A retained null code means
the precise rejecting condition is unknown.

Named routing rules belong to groups. Their ordered targets reference distinct
enabled group entries; names cannot replace positional aliases. Pointer validates
all target accounts and discovered routes before configuring a private engine Combo.
Disabled or unavailable targets are skipped; a rule needs an authorized live target. Failover and weighted
round-robin use the upstream engine; direct public Combo writes are rejected.
Aggregate group routing usage uses `group-routing` attribution, while upstream
request diagnostics retain physical attempts. A rule's engine identifier is stable
for one owner/group/name and cannot be supplied to bypass a group's public names.

The Gemini bridge recognizes the engine's Codex quota/header control events and
final-answer labels without treating them as generated content or completion.
Account entitlement metadata is omitted from Gemini responses; unknown protocol
events and incomplete streams still fail. Responses string input is expanded to
its equivalent user-message list before engine dispatch. Aggregate usage uses
PostgreSQL's wide sums, including cache counts, and returns numeric JSON beyond
the 32-bit per-request token range.

Responses compaction uses `/v1/responses/compact` with the same instance boundary
as Responses generation. Cache and reasoning counts preserve missing versus zero;
Anthropic cache reads/writes count inside the total prompt size.
Search and vision helper settings are owner-scoped upstream controls. Enabling a
helper can consume the selected account's allowance. Native client injection and
self-update remain disabled.

Catalog refresh includes public benchmark feeds and retains previous evidence on
failure. The Models screen offers explicit refresh and source health. With full
background maintenance disabled, `POINTER_CATALOG_JOBS_ENABLED=true` enables only
catalog refresh with the existing source interval and retry backoff; it does not
invoke Pointer's former provider authentication/discovery handlers.

## Packaging and updates

The dependency is pinned to published OpenCodex 2.100.19 (registry git head
`202d93b9593928ba81e0323fbde30926f1449e4f`). No upstream source files are patched.
Both build paths must retain the engine package, its worker entrypoint and all
upstream runtime assets. The headless artifact carries Bun 1.4.5.

`POINTER_ENGINE_STATE_DIR` selects private persistent storage.
`POINTER_ENGINE_PROCESSES` defaults to two concurrent owner processes;
`POINTER_ENGINE_IDLE_MS` defaults to five minutes. A stream holds its lease until
completion or cancellation. Busy capacity is reported as retryable failure;
idle eviction preserves files and waits for process exit before reusing a slot.
These limits bound process count, not individual provider latency or total RSS.

An upstream update requires reviewing public API/config changes, updating the
exact pin and lockfile, then repeating engine HTTP, PostgreSQL lifecycle,
packaging, provider and resource acceptance. Update merging is not automatic
proof of compatibility.

The engine state directory is not rolled back with the program. Before an
upgrade ships, start the previous engine on a state directory the new one has
written and check that it still lists its providers, keys, combos and custom
models. For 2.79.0 after 2.100.12 it does: 2.79.0 drops only the fields it does
not know (some OAuth account details, newer pacing and cost fields) and rebuilds
its routing history from the usage log. State written by 2.100.17 is read the
same way by 2.100.12 and by 2.79.0: a provider with two keys, a combo, a custom
model, a display name and model costs are all listed, and a request through the
provider is answered.
State written by 2.100.19 is read the same way by 2.100.17.

2.100.17 keeps every management route and the configuration Pointer writes;
its new settings are optional (more compaction instructions, denied models, a
per-provider price multiplier). Its provider presets add one more key-based
service, which the Providers screen lists like the others.

2.100.19 keeps the same management routes, the worker's `loadConfig` and
`startServer`, the account store the offline import uses, and the configuration
Pointer writes. Its one new setting, `openaiBatch`, is optional and only turns
on a command-line feature. The rest of 2.100.18 and 2.100.19 changes the
desktop app, remote links, the advisor and provider adapters; a dispatched turn
is now sent once only.

Changes adopted with 2.100.12:

- The engine can send usage telemetry once consent is given. Managed engines run
  with `OCX_TELEMETRY=0` and `DO_NOT_TRACK=1`, and the worker refuses to start
  without them.
- Chat Completions responses carry `x-opencodex-request-id` too.
- `/api/config` provider rows carry presentation-only fields that
  `PUT /api/providers` refuses. The compatibility edit removes all of them
  before it writes a provider back.
- Signing in to Google Antigravity needs `acknowledgeAntigravityRisk: true`.
  The Providers screen sends it only after the person ticks the warning about
  that provider's terms.

## Acceptance status

Synthetic HTTP fixtures exercise account isolation, provider management, all
three upstream incoming protocols, streamed Gemini tools and matching results,
Responses continuation, cancellation, provider errors, restart persistence and
bounded capacity. Disposable PostgreSQL acceptance exercises authenticated
connections, catalog/group/instance creation, positional aliases, usage writes,
cross-instance continuation rejection and key revocation.

The Providers list and per-provider pages use the upstream preset and admitted
OAuth discovery interfaces. Each provider owns its account setup and model list;
ChatGPT device login, remote OAuth redirect/code submission, upstream key presets
and custom endpoints share that structure. Authentication UI coverage is not
proof that every external subscription works. The same screens also build as a host-runtime
module; see [the shared UI contract](shared-ui.md). Browser fixtures verify two
isolated mounts without another React runtime or an iframe. Host deployment and provider acceptance must be verified on each installation;
fixture coverage alone does not establish them. Cold-imported Codex credentials
remain validation-pending until the upstream account validation flow performs its
quota and generation checks. Passive quota inspection does not clear this gate.
Retain a paired PostgreSQL and private-engine backup before migration, stop the
previous credential writer, and never force validation flags to bypass checks.

## Bounded failure receipts

Usage retains `pointer.engine-failure.v1`: initial HTTP status is separate from
terminal outcome, with allowlisted event types, monotonic timings, local abort
attribution, source commit and trusted engine process generation/exit. The
supported Responses `x-opencodex-request-id` (`ocx-` plus 32 hexadecimal digits;
older retained IDs have seven uppercase hexadecimal digits) links a bounded
`/api/logs` lookup to exactly one request's aggregate attempts. Other endpoints
do not expose that header and retain an explicit correlation gap.
A log attempt can include several physical
sends; per-send status/timing, provider acknowledgement and upstream WebSocket
close details remain unavailable. Missing/ambiguous/oversized log reads preserve
a coverage gap and never trigger a retry or change inference output.

Compact sanitized receipts are fsynced before usage database queries. The
private bounded spool (`POINTER_DIAGNOSTIC_SPOOL`, managed default
`/var/lib/pointer/diagnostic-spool`) replays stable usage IDs after restart,
preserving unknown pricing instead of recalculating a historical cost. Capture
failure/overflow has a durable coverage marker. Stats returns only the authenticated
owner's receipts; the existing request filter selects an exact request ID.
No prompts, responses, provider-controlled close text, credential headers,
hidden reasoning or blanket engine stdout/stderr enter this capture contract.
