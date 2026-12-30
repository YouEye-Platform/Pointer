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

## Which providers Pointer offers

Pointer is shipped by a company to people who run it for their household, so it
offers only providers whose terms let a product like it offer them:

- metered API keys billed to the key's owner (OpenAI, Anthropic and Google API
  keys, OpenRouter and the other routers and clouds);
- plans whose terms allow any tool, used with the owner's own key (MiniMax,
  OpenCode Go and Zen, Fireworks FirePass, Chutes and the like);
- one sign-in that mints an ordinary metered key (OrcaRouter);
- model servers on the owner's network (Ollama, vLLM, LM Studio, LiteLLM);
- Custom endpoints the owner adds by address, or from a provider file
  ([provider-file.md](reference/provider-file.md)): each entry is a Custom
  endpoint named `custom-<id>`;
- the models of Market apps that serve them (Ollama, LiteLLM, LocalAI), which
  YouEye gives to the people each app lets in (below).

Subscription sign-ins whose terms forbid other apps are not offered: ChatGPT,
Claude, GitHub Copilot, Google's Antigravity, Cursor, the Grok sign-in and the
like, and neither are coding plans whose terms forbid API or backend use. ChatGPT
models are reached through an OpenAI API key. A provider that has both a metered
API and such a plan is offered at its metered address only: Qwen Cloud's preset
loses its token-plan choice and defaults to pay as you go, a connection at the
token plan's address is refused, and one saved there is not usable and is
deleted like an unoffered provider (`NOT_OFFERED_ENDPOINTS` in the same file).

The list is `packages/contracts/src/offered-providers.ts`, one line per engine
provider id with the provider's terms page beside it. It is an allowlist: a
provider the engine adds in a later release stays hidden until someone reads its
terms and adds its line. To offer a provider, check its terms allow a product
like Pointer to offer it, then add one line with the link (also for a provider
the engine added after the list began: an offered name is an engine provider's,
never a Custom endpoint).

A Custom endpoint is any name that is not an engine provider's. An owner may
have named one before a later engine added a provider of that name (an `omlx`
endpoint for a local server, before 2.100.28 added an oMLX preset). Pointer
stored connections for any engine provider only until the list began, with
2.100.21; since then it stores one only for a provider on the list. So a name
the engine learned after 2.100.21 that Pointer does not offer stays a Custom
endpoint: shown, usable, open to changes and never deleted
(`ENGINE_PROVIDERS_BEFORE_OFFER_LIST` in the same file). A new connection by
such a name is refused, though: the engine fills a row of that name from its own
entry for the provider (address, models, headers), which nobody has reviewed. An id taken off the
list later that is not in that set goes to `KNOWN_UNLISTED_PROVIDERS`, so its
connections are still removed.

Pointer's server applies the list to every engine answer the screens read
(presets, sign-ins, key providers, connections and models) and refuses, with 403,
a sign-in, a key or a new connection for a provider that is not on it (a name
the engine learned after the list began is a Custom endpoint, as above). It also
refuses a connection, new or changed, that names an engine adapter other than
the three APIs a Custom endpoint offers (OpenAI Chat Completions, OpenAI
Responses, Anthropic Messages) or its offered provider's own (Gemini's, Azure
OpenAI's, Ollama Cloud's): the others drive subscriptions and agent programs
(Cursor, Kiro, Claude Code, Mistral Vibe), which Pointer does not offer. A
connection already stored on such an adapter is removed like those providers'
(below); a stored Custom endpoint keeps any API an offered provider speaks. A provider
on the list is usable, and its models are listed, only once it is set up: a key
(or headers) for a key provider, at least one signed-in account that needs no new
sign-in and is not paused for a sign-in, nothing for a server on the owner's
network. A fresh owner therefore has no models until they add a provider. The
rule is `connectionUsable` in the same file, used by the server's catalog and the
web alike. The engine's built-in ChatGPT row stays in its configuration (the
engine needs a default provider) but is never shown or usable.

When an owner's engine starts, and on every catalog sync, Pointer deletes what the
engine still stores for providers it no longer offers: their sign-ins, the
ChatGPT accounts signed in through Pointer, and connections the owner added with
their keys, also one whose adapter drives a subscription or agent program. A box updating to this release therefore loses those sign-ins and
keys; API keys, model servers and Custom endpoints stay. Each removal is one
server log line naming the provider and how many, never a token or an account.
With nothing stored, the check only reads the engine's lists. (The engine's main
ChatGPT slot holds a native Codex sign-in, which a managed engine never makes;
the engine does not delete it, so Pointer leaves it, unused.) Saved group entries of a removed provider stay, with no live target, so
a group routes to its next model and the entry works again if the provider is
added back.

## App providers

A Market app that serves an OpenAI-compatible API (`provides: - type: ai-models`
in its manifest) is a provider in the engine of **every person the app lets in**,
named `app-<app id>`, an `openai-chat` provider with `allowPrivateNetwork: true`,
the app's key or none (`keyOptional`), and `disabled` while the app is stopped or
the person paused it. The YouEye Control Panel sends one record per app with the
people it admits (`PUT /api/platform/v1/app-providers/market:<app id>`,
[managed-youeye.md](managed-youeye.md#app-providers)); Pointer keeps it in its
own table (`managed_app_providers`, `managed_app_provider_people`) and a
background job (`services/app-providers.ts`) brings each person's engine in line,
one person at a time, starting an engine that is not running: a person has the
app's models before they first open YouEye AI. Every engine start puts the
person's `app-*` providers right too (adds what is wanted, changes what differs,
deletes every app provider Pointer knows of that is not theirs, a removed app's
too), so an engine restored from a backup loses one whose app was removed. A
person whose engine could not be reached is tried again after 30 s, doubling up
to an hour; a provider their engine refuses waits the same way by itself, and
their other app providers still go ahead. The log names a refused provider with
the engine's status and reason, once per cause and without the app's key or
header values.

The next person's turn starts as soon as this one's models are saved. The
catalog rebuild that makes them usable takes seconds and is shared: one runs at
a time, whoever saves models while it runs shares the next, and one that has not
started waits for the models being saved and for the pass over the app's people,
10 s at most (not while the pass itself waits for a turn that Test model began).
A turn holds no engine slot while it waits: it lets a sync of the same person
that is under way save its models before it takes their engine, and when one
starts meanwhile it gives the engine back and syncs after it. A pause waits for
the person's turn before it takes the engine too.

- **Who gets it** is the app's access in YouEye: everyone for a household app,
  the owner alone for Only me, the members of the chosen groups. A change of
  access or of the household reaches each engine in the background.
- **What a person can do:** pause and resume it (`PATCH
  /api/connections/providers?name=app-…` with `disabled`, kept as their own
  `paused`, which survives every change the app makes). Editing, a key and
  removal answer 409 `managed_resource_protected`, and `POST
  /api/connections/providers` refuses a name starting `app-`: it goes when the
  app is removed in the Market. A provider file can't save it.
- **Models that arrive later.** Every 5 minutes Pointer reads each running app's
  `GET <base_url>/models` once (no engine) and keeps the sorted ids' hash; when
  the list changed, each person's engine refreshes that provider's models and
  their catalog is synced, so a model pulled in Ollama after it started appears
  on its own. A read that fails removes nothing. When the app answers with
  models and a person has none of them, their engine is asked to refresh also
  when the list is the one Pointer knows. An engine that read the app and still
  offers nothing is not asked again until the list changes, the app starts again
  or Pointer restarts.
- **A refresh that failed is not done.** The engine answers a refresh with 200
  and `discovery.status: failed` when the app did not answer it (also for 30 s
  after a failure). Only `ok` (or `applicable: false`: the record names its own
  models) ends the wait. Anything else is tried again after 30 s, doubling as
  above and counted from the failed read, without writing the provider again.
  When the app answers again after a read that failed, a waiting refresh runs as
  soon as the engine asks again: at once, or when its 30 s are over.
- **An app that is starting.** After a `PUT` with `running`, at Pointer's start
  and after a catalog sync that found no models for a running app, Pointer reads
  the app's list after 2, 5, 10, 20 and 30 s, then every 30 s, until it answers
  or 10 minutes are over; the 5-minute round goes on from there. There is one
  such series per app; it ends when the app is stopped, removed or its record
  changes. The people of an app that was stopped and starts again are put right
  when it first answers, after 30 s at the latest: an engine told sooner would
  ask the app too early and then wait 30 s.
- **A person with no working provider.** When a person is first given an app
  provider and nothing else in their YouEye AI is usable, the app's first chat
  model (in the app's order, embedding models skipped) is put first in their
  "My models" group once it is running with models, so their apps work at once.
  It happens once per person and app: a model they remove is not added back, and
  a person who had a working provider, or whose group serves something by then,
  gets no pick. An empty `secondary` or `utility` slot of any group answers with
  the `default` model, so a one-model group serves apps that ask for `utility`.
- **A stopped app** keeps its people; its provider is disabled and its models
  unavailable until it runs again. Once the app answers after its start, its
  models are back by themselves, as a rule within half a minute.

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
Google's embedding methods and the broader Gemini multimodal matrix are not served.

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

## Models other than chat

Each discovered model has one or more kinds: `chat`, `image`, `speech`
(transcription), `video`, `tts`, `embedding`, `rerank` and `decision`, kept in
its `raw_metadata` with no schema change. A type a person chose comes first,
then what the provider's own list says (OpenRouter's modalities, the
capabilities LocalAI and Ollama report, LiteLLM's `mode`), then the reference
catalog's output modalities, then the model's name; anything else is `chat`.
Pointer reads a provider's list itself for this, since the engine's list leaves
out what does not chat. Chat routes, the `default`/`utility` aliases and routing
rules take chat models only.

**The engine serves chat, and videos where it has the provider's API.** Pointer
answers every other route itself (`services/relay.ts`): it checks the key, the
group and the kind as for chat, reads the connection from the engine's saved
configuration (its address, keys and headers), and passes the request on.
Nothing is written there, and no engine is started for it. An app of the Market
is asked at its own address. A picture or a video that such an app gives as a
link to its own web address, where people have to sign in, is fetched from the
app and put in the answer; a link to the internet stays a link. Several keys of
one connection are tried in turn
when one is refused, out of credit or over its limit. Where a provider's form
differs from OpenAI's, Pointer translates the request and the answer:
OpenRouter's and xAI's images and videos, TypeSafe's decisions and the
re-ranking routes of other servers. A connection with a sign-in, or with
an API that is not OpenAI's, has no such routes: it serves chat only, and such
a request is answered with
`400 media_connection_unsupported`.

**OpenAI.** The engine sends chat of an OpenAI API key (`openai-apikey`) to
`https://api.openai.com/v1`, whatever address it is given. The engine has a ChatGPT
connection (`openai`) of its own that Pointer does not offer; it is on by default,
and the engine refuses to turn off its default provider or its last enabled one.
So while the owner's OpenAI API key is usable the catalog sync makes the key the
engine's default and turns `openai` off; the engine keeps both across restarts.
From then on any connection may be the engine's default, so before the
connection that is the default is deleted or paused Pointer makes another enabled
one the default (the OpenAI API key first), and puts it back when the engine then
refuses the request for another reason (a group still routes to the provider).
Only when it is the last enabled one does Pointer turn `openai` back on as the
default; the engine first checks that ChatGPT's address is not a
private one, so where the box's DNS blocks it the request is refused with
`409` and asks for another provider first. A request to delete the `openai` row
itself is refused.

**Videos.** Every provider's jobs have one address. Connections whose engine
provider has `videoApi: "openai"` go through the engine, which seals each job id
(`video_ocx_…`) to the principal that made it; engines listen on loopback only,
so that principal is the same across engine restarts and a job can still be read
after one. OpenRouter, xAI and servers with OpenAI's video routes are asked directly. A server without
jobs (LocalAI) answers only when the video is finished: Pointer keeps the job
in its database, makes an app's videos one after another and says so when a
restart cut one off. The caller always gets Pointer's own handle
(`video_ptr_…`), signed for one owner and instance like a continuation handle,
and Pointer refuses any other.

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
failure. The Models screen offers explicit refresh and source health. YouEye runs all
background maintenance (`POINTER_BACKGROUND_JOBS_ENABLED=true`); without it,
`POINTER_CATALOG_JOBS_ENABLED=true` enables only
catalog refresh with the existing source interval and retry backoff; it does not
invoke Pointer's former provider authentication/discovery handlers.

## Packaging and updates

The dependency is pinned to published OpenCodex 2.100.38 (registry git head
`d6ebcceb3c4a44aed65792dfca27876147aecfdf`). No upstream source files are patched.
Both build paths must retain the engine package, its worker entrypoint and all
upstream runtime assets. The headless artifact carries Bun 1.5.0.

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
State written by 2.100.19 is read the same way by 2.100.17, state written by
2.100.21 the same way by 2.100.19, state written by 2.100.22 the same way by
2.100.21, state written by 2.100.25 the same way by 2.100.22, state written
by 2.100.28 the same way by 2.100.25 and by 2.100.22, state written by
2.100.29 the same way by 2.100.28 and by 2.100.22, state written by
2.100.30 the same way by 2.100.29, by 2.100.28 and by 2.100.22, state written
by 2.100.35 the same way by 2.100.30 and by 2.100.22, and state written by
2.100.38 the same way by 2.100.35, by 2.100.30 and by 2.100.22, a signed-in
account and the usage totals included. The one exception for 2.100.38 is
continuing a saved answer (`previous_response_id`): once the saved answers take
more than 1 MiB, it adds new ones to a second file,
`responses-state.json.delta.jsonl`, and folds that into `responses-state.json`
only now and then. An older engine does not read the second file, so after going
back it answers `previous_response_not_found` for the answers that were only
there. Older answers continue, and so do new ones.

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

2.100.20 and 2.100.21 keep the same management routes, the worker's `loadConfig`
and `startServer`, the account store and the provider editor fields Pointer
writes back. Their new settings are optional, among them an Ultra Fast account
list, a switch for retrying refused replays, a revision on the compaction
recovery setting and `creditsLast` in the Codex pool settings. The main Codex
account's usage lock now stops at 98% of either window by default (the short
window stopped at 90% before). The engine's own settings can lift that lock
until the window resets; Pointer does not relay that setting. Provider rows may
carry `nativeOnlyCompaction`, and request logs carry the engine's error code for
image, search, audio and context requests.

2.100.22 adds or changes no management route, worker export or dependency, and
no new setting; at its first start it moves the engine's stored subagent model
list to version 5 (a plain GPT-6.2 Astra there becomes GPT-6.3 Astra), which
2.100.21 reads unchanged. It adds GPT-6.3 Astra to the model lists of providers
that carry the GPT-6.2 models: on offered providers (an OpenAI API key,
OpenRouter, TokenLab, Modelflare) it is listed like their other models; the
sign-ins and coding services that also list it (the ChatGPT sign-in, Copilot,
Devin, Kiro, CodeBuddy) are not offered, so it does not appear through them. The
ChatGPT sign-in's GPT-5.6 ceiling drops to 872,000 tokens and the engine's
default subagent models move to GPT-6.3 Astra; Pointer offers neither.

2.100.23 to 2.100.25 add or change no management route Pointer calls, no
worker export, dependency or setting, and move no stored state at first start;
they add no provider, preset or sign-in. A failed provider save now restores
the whole in-memory configuration. For key providers: a 403 or 429 that
names a concurrent-request limit is a short rate limit (five seconds or its
Retry-After) rather than a spent quota or a refused key; a Mistral key refused
for its scope makes that one request try the provider's other keys, and the
saved active key stays as it is. Chat Completions requests for a reasoning
model to an OpenAI, Azure OpenAI or Copilot address (in Pointer, a Custom
endpoint there) no longer carry temperature or top_p; the OpenAI API key and
Azure presets use Responses and are unchanged. OpenCode
Go's DeepSeek V4 Pro gets its context size and reasoning levels, and its
four free models stay usable when the shared allowance runs out. A Custom
endpoint the owner points at Volcengine Ark's agent or coding plan address gets
that plan's model list when it has none; the offered Volcengine preset has no
address choice, so it stays pay-as-you-go. The worker's memory watchdog may now
run a garbage collection while no request is running, at most once a minute.

2.100.26 to 2.100.28 change no management route Pointer calls, no worker export
(`loadConfig`, `saveConfig`, `startServer`) and no dependency. Provider rows
gain an optional `embeddingModels` list and ChatGPT pool accounts an
`ultraFast` flag; new settings (`autoSpeed`, `agyDelegation`,
`compactionOverflowShrink`, provider `omitImageDetail` and
`messagePhaseInference`, image and tool limits a model may declare) are optional,
and nothing Pointer writes is refused. At first start the engine adds MiniMax-M4
to a MiniMax connection whose saved model list is still the engine's earlier
default, which 2.100.25 reads as one more model, and rebuilds its usage filter
index (version 6; an older engine rebuilds its own). New provider ids: oMLX and
Rapid-MLX (local servers), ModAPI, Nodecode, and the Cursor and Mistral Vibe
agent adapters, none offered; no new sign-in. Command Code's key calls move to
its `/v1` address. New management routes (a session inspector, short-lived
links, reset-credit confirmation, the effective auto-review settings) are not
ones Pointer forwards, and the engine reaches no new host by default.

2.100.29 changes no worker export, dependency or setting, moves no stored state
Pointer keeps, and adds no provider, preset or sign-in. Of the management
routes Pointer forwards, only `GET /api/models` changes, and only for a Remote
Link child's passive read. Requests to Command Code's provider API (an offered
key provider) now carry a `CommandCode-Session-Id` header, which that API
requires from 2026-12-23. The engine hashes it from the request's conversation
signals; for Pointer's requests that is the private `session_id` Pointer sends,
a hash that names no person or key. It stays the same across a conversation's
turns when the calling app names its conversation in a header
(`x-opencode-session`, `session_id`, `session-id`, `thread-id`,
`x-claude-code-session-id` or `x-session-id`), or else in the body: the
`prompt_cache_key` of a Chat Completions or Responses request, or the
`metadata.user_id` of a Messages request (Claude Code's session, without its
token of each turn). An app that uses one key, or one user id, for all of a
person's chats gives those one session; another person or app never shares it.
When neither names one, Pointer sends no `session_id`, and
the engine gives the request a session of its own, which everything it sends for
that turn shares (OpenCode Go's `x-opencode-session` too). Embeddings and requests to
other providers do not carry it; a Test model run sends a fresh id per test.
The rest changes Remote Link (a new overrides route Pointer does not forward,
and passive model and config reads for a linked child), Windows lock and npm
cleanup, the inbound WebSocket bridge (Pointer uses HTTP), admission checks on
`/v1/memories` (not forwarded), encrypted-reasoning recovery (a verification
error ending in a short relay tag is recognized; a refusal marked not to be
retried is remembered for the blobs it named, never for the whole identity), a
Responses replay that no longer edits the caller's input items, blank
`metadata.user_id` and `thread-id` values that are now ignored, and adapters
Pointer does not offer (Kiro, the Antigravity and Mistral Vibe agents).

In 2.100.30 the management routes Pointer forwards take the same requests, no
worker export changes, and there is no new provider, preset or sign-in. The only
dependency change is the engine's own `bun` package (1.5.0, the version Pointer
already runs it with; the worker uses Pointer's Bun either way). It moves no
stored state: the account store gains optional fields for the Claude sign-in
only (an account order, and which choice was made by hand), and the one new
setting value is a rotation strategy for the ChatGPT account pool. Pointer
offers neither sign-in.

Usage counts more: a successful image answer that names its tokens is now
recorded (answers above the engine's log inspection limit are not), so image
jobs can add tokens and an estimated price to a provider's last 7 days. Totals
include answers that gave only a total, and a request without a known total no
longer counts as measured. Usage rows add how many attempts had a known token
count and the tokens of those attempts.

A provider header whose whole value is `$NAME` or `${NAME}` is now read from the
engine's environment, as an API key written that way already was; 2.100.29 sent
it as written. When that name is not set, the header is left out. The managed
engine's environment holds no provider key and nothing of the server's: only
paths, the switches above and the two tokens of that engine process, which
change at every start and are accepted only on its loopback port. Any other
value, `a$b` included, is sent as written. A configured header now also replaces
one the engine sets itself when only the capitals differ, and on Azure OpenAI a
configured `api-key` header wins over the saved key. The native Ollama adapter
sends no such `$NAME` header to a local server, and refuses a request that would
send one over plain HTTP to another machine.

For offered providers: request bodies go out as bytes, because Bun could reset a
text upload before the answer began. The model list of a Kimi coding key belongs
to that key, so another key reads its own list. In a model group, OpenRouter's
refusal of one request that could cost more than the remaining credits no longer
rests every OpenRouter target of the group, and a relay's bare
`{"type":"keepalive"}` event no longer counts as output, so the group can still
move on. `/v1/responses/compact` answers a context overflow error when a
provider refuses the reasoning in a conversation and nothing readable is left
once it is taken out, instead of a summary of nothing, and its requests to
OpenAI's own API now carry the headers configured on that connection. The rest
changes the ChatGPT and Claude account pools, the image, search and memory
helpers, the command line, Remote Link, Windows, and adapters Pointer does not
offer.

From 2.100.31 to 2.100.35 no worker export, dependency or offered provider id
changes. Five providers are new (Atlara, CometAPI, NodeHelix, NotHoly and SubQ);
none is on Pointer's list, so they stay hidden. The preset of `opendesign-go` is
now called OpenDesign Router. The links to a provider's key page carry referral
codes for OpenDesign and RunAPI; the Providers screen removes those before it
shows the link.

A request that forces a tool (`tool_choice` naming a tool, `any` or `required`)
on a Claude model that does not take one is now answered with a 400 that says
so, when the provider speaks Anthropic's own protocol; a Claude model behind an
OpenAI-style relay is not checked. Those models are Opus and Sonnet from 5.5 and
Fable from 5.1. 2.100.30 sent `auto` instead without telling the caller, and sent
the forced choice on for Opus after 5.5. Pointer leaves the engine's advice to
change an engine setting out of that answer. In a group that also has a member
that can keep the forced choice, the engine skips the Claude member instead: the
next such member answers the request, and its provider bills it. 2.100.30 sent it
to Claude. The engine still sends `auto` to Claude, in a group too, for
OpenCode 1, which forces a tool on every structured step and does not try again
after a refusal. It knows that client by its `User-Agent`, so Pointer passes on
the bare value `opencode/1` when the caller is OpenCode 1, and no other
`User-Agent`. The engine sends that value on to providers it reaches over the
Responses protocol, such as OpenAI's API.

At its first start the engine updates what an earlier release had filled in by
itself in the saved configuration. A value a person picked that is exactly the
earlier shipped one looks the same to it and moves too:

- The shipped model lists of saved OrcaRouter, AI/ML API, BizRouter, Google,
  Meta and MiniMax providers gain the newer models, with their context and input
  details.
- `gemini-4-argon` becomes `gemini-4-carbon` in a saved Google provider, because
  Google deprecated it and already answers its requests with Carbon. A Pointer
  group keeps the name it was saved with; if Google's own list no longer has
  Argon, that entry is unavailable until Carbon is picked.
- A default model that is still the earlier shipped one moves once: the OpenAI
  API, OrcaRouter, AI/ML API, BizRouter and TokenLab to GPT-6.2 Sol. The helper
  model for web search and image reading moves once from GPT-5.6 Luna to GPT-6
  Luna.
- Reasoning levels an earlier release had listed wrongly for a model are
  corrected.
- `providerDefaultModelsVersion` and `helperModelDefaultsVersion` record that the
  one-time moves were done, so a later choice stays.

Once a day the engine also removes a request-history index in an older format,
or one not read for a month, when the usage log still covers what it holds.

The management routes Pointer forwards take the same requests, with stricter
checks: a body that is not a JSON object is refused, and so is a new provider
whose default reasoning level is missing from its own list. `GET /api/logs` also
lists answers still being delivered. A request body with more than a million
objects and arrays is refused, and very large bodies share a limit; over it the
engine answers 503 with `Retry-After`. Messages requests to OpenAI's API ask for
at least 16 output tokens, the smallest number it takes. The new background
refresh of model lists stays off with `catalogAutoRefresh`, and compressing the
usage log is a setting Pointer leaves off. The rest changes the ChatGPT and
Claude account pools, the command line, Remote Link, Windows, and adapters
Pointer does not offer.

From 2.100.35 to 2.100.38 no worker export, dependency or offered provider id
changed. The three new providers (Telnyx, OpenLux and AIgrow) are not on
Pointer's list and stay hidden. For the providers Pointer offers:

- A connection to a provider that was idle for 30 seconds is no longer used
  again, so a request does not fail on one the network had already dropped.
- On Anthropic's own protocol, a developer message between a tool call and its
  result no longer loses the result.
- A Gemini tool whose input schema uses the same part several times (`$ref`)
  keeps that part's type.
- Chat Completions requests to OpenAI's API ask for at least 16 output tokens, as
  Messages requests already did.
- OpenRouter also gets `prompt_cache_key`, so repeated prompts can cost less. For
  Chat Completions and Responses it is Pointer's own scoped value; for Messages
  the engine derives a hash from the caller's user id or from the model, system
  prompt and tools.
- When a conversation carries an earlier web search and thinking after it, newer
  Claude models at Anthropic's own API are asked to leave out a thinking block
  that no longer matches, instead of refusing the request.
- A provider error with the code `usage_limit_reached` counts as a rate limit.

The rest does not reach Pointer:

- The shared budget for request bodies being received
  (`maxConcurrentInboundBodyBytes`) went from 512 MiB to 1 GiB. It counts only
  compressed bodies, or all of them when a single body may be over 256 MiB.
  Pointer sends the engine no compressed bodies and leaves both settings alone.
- A usage row stores a price only when `modelPriceReferences` is set, which
  Pointer does not do.
- The stricter GitHub Copilot address check, the new retry and wait rules for
  Claude accounts, and the clearer failure of a group that skips an account pool
  belong to sign-ins Pointer does not offer.
- Moving a renamed model at a start now also covers API key budgets, which
  Pointer does not have.
- The other new settings are optional. The management routes Pointer forwards
  take the same requests; some rows gain optional fields.

`usage-totals-cache.json` is new in the state directory. The engine builds it from
the usage log, and older engines ignore it.

Changes adopted with 2.100.12:

- The engine can send usage telemetry once consent is given. Managed engines run
  with `OCX_TELEMETRY=0` and `DO_NOT_TRACK=1`, and the worker refuses to start
  without them.
- Chat Completions responses carry `x-opencodex-request-id` too.
- `/api/config` provider rows carry presentation-only fields that
  `PUT /api/providers` refuses. The compatibility edit removes all of them
  before it writes a provider back.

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
