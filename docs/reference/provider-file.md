# Provider file (`youeye.ai-provider.v1`)

A provider file lists one or more model servers that take a key (or none): an OpenAI-compatible proxy such as
LiteLLM, an Ollama on another machine of the home network, a company endpoint. It is YAML or JSON, and it is added
in **Settings → AI → Providers → Add a provider → Add from a file** (choose the file or paste its text), or with
the CLI:

```bash
pointer provider add --file providers.yaml      # - reads standard input; --replace replaces names that exist
pointer provider export custom-litellm          # prints the file; --with-key includes the key
```

Each entry becomes one Custom endpoint of the person who adds it, named `custom-<id>`; apps and other people do not
see it. A file never holds a sign-in (OAuth): keys only. The schema, parser and translation are one module shared by
the server, the web and the CLI (`packages/contracts/src/provider-file.ts`).

## Example

```yaml
schema: youeye.ai-provider.v1
providers:
  # LiteLLM on the home network, with its key and a fixed model list.
  - id: litellm
    name: LiteLLM at home
    base_url: http://litellm.home.arpa:4000/v1
    key: sk-your-litellm-key
    models: [gpt-mini, claude-haiku]
    default_model: gpt-mini
  # Ollama on another machine of the home network: no key, models read from the server.
  - base_url: http://192.168.1.20:11434/v1
```

The second entry has no `id`: it is made from the address's host (`192-168-1-20`), so it is added as
`custom-192-168-1-20`.

## Fields

| Field | Required | What it is |
|---|---|---|
| `schema` | yes | `youeye.ai-provider.v1` |
| `providers` | yes | 1 to 50 entries |
| `providers[].id` | no | `[a-z0-9-]{1,40}`; the provider is added as `custom-<id>`. Default: made from the address's host (`http://litellm.lan:4000/v1` → `litellm-lan`). Two entries with one id are refused. |
| `providers[].name` | no | Shown while adding (default: the id) |
| `providers[].api` | no | `openai-chat` (default), `openai-responses` or `anthropic`: the APIs the Custom form offers |
| `providers[].base_url` | yes | `http://` or `https://`, with the path the API answers under (usually ending `/v1`). No user or password in it: the key goes in `key`. A public address needs `https://` unless `private_network: true`. |
| `providers[].key` | no | Sent as the API key. Without one, the server is called with no key. One line, at most 4000 characters. |
| `providers[].headers` | no | Extra request headers, at most 20 (`X-Team: research`) |
| `providers[].models` | no | A fixed list of model names, for a server without `GET /models`. Without it the models are read from the server. |
| `providers[].default_model` | no | One of `models` when a list is given |
| `providers[].private_network` | no | Whether the address is on the owner's own network. Default: true for a private, loopback or link-local address, `localhost`, a `.local` or `.home.arpa` name, or a single-label name (`ollama`). |

A field that is not in this table is refused with its path (`providers[0].defualt_model: This field is not part of a
provider file`), so a typo never drops a setting silently. Every problem of a file is shown at once, each with its
path, and nothing is added until the file has none.

## Adding a name that exists

A provider of the same name (`custom-<id>`) is skipped unless the person chooses **Replace it** (the CLI's
`--replace`). Replacing writes the whole entry again: the address, API, headers and model list come from the file.
When the file has no key, the provider's saved key is kept, and so are its saved headers if the file has none (a file
saved without its key has neither); when the file has a key, it is used.

## Save as a file

A Custom endpoint's page has **Save as a file**: it downloads that provider as a provider file (`<id>.yaml`), with
its key and header values only when the person ticks to include them (the tick names what the endpoint has: the key,
the header values or both; anyone who has the file can then use them). The
file adds the provider again as `custom-<id>`, here or on another YouEye: an endpoint already named `custom-<id>` is
offered for replacing, and one saved under another name (`lab` is saved with `id: lab`) is added beside it as
`custom-lab`. Providers from Pointer's list and providers apps bring are not files.

## Server routes

Both on the person's own management API (`/api/connections`, no admin needed):

- `POST /api/connections/provider-file/read {text}` reads a file without adding anything: `{ok: false, problems:
  [{path, message}]}`, or `{ok: true, providers: [{name, api, baseUrl, hasKey, models, defaultModel, privateNetwork,
  body}]}`, where `body` is what `POST /api/connections/providers` takes for that entry. Always 200.
- `POST /api/connections/providers` with a read entry's `body` adds it; for a name that exists, an entry without a key
  is sent with `keepKey: true` beside `name`, and the server writes a Custom endpoint with its saved key (and its saved
  headers when the entry has none).
- `POST /api/connections/provider-file {name, withKey?}` answers `{file, filename}` for one Custom endpoint; 404 for
  any other name, 409 `managed_resource_protected` for a provider an app brings (`app-*`).
