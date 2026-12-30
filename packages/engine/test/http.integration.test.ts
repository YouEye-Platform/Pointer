import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EngineProcess } from "../src/process";
import { EngineCapacityError, EnginePool } from "../src/pool";
import { ContinuationScope } from "../../../apps/server/src/services/engine-continuation";
import { projectEngineResponse } from "../../../apps/server/src/services/engine-response";
import { googleEngineRequest, googleEngineResponse } from "../../../apps/server/src/services/engine-google";
import {projectEngineAttempts} from '../../../apps/server/src/services/engine-failure-receipt';

// Every test here starts at least one engine process, and loading the pinned engine takes 1.5-2 s on an idle
// 4-core machine (most of each test); a restart doubles it. Under load (another verify beside this one) that passed
// bun's 5 s default at random, so each test gets a minute: a hung engine still fails, a busy machine does not.
setDefaultTimeout(60_000);

const roots: string[] = [];
const engines: EngineProcess[] = [];
const pools: EnginePool[] = [];
const servers: ReturnType<typeof Bun.serve>[] = [];
const requests: { owner: string; body: any; authorization: string | null }[] = [];
let cancelled = false;

afterEach(async () => {
  for (const pool of pools.splice(0)) await pool.stop();
  for (const engine of engines.splice(0)) await engine.stop();
  for (const server of servers.splice(0)) await server.stop(true);
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  requests.length = 0;
  cancelled = false;
});

function upstream(owner: string) {
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname === "/v1/models") {
        return Response.json({ object: "list", data: [{ id: "fixture-model", object: "model", owned_by: owner }] });
      }
      const body = await req.json() as any;
      requests.push({ owner, body, authorization: req.headers.get("authorization") });
      if (body.messages?.some((row: any) => row.content === "force-provider-error"))
        return Response.json({ error: { message: "Synthetic provider refusal", type: "invalid_request_error" } }, { status: 400 });
      const toolResult = body.messages?.findLast((row: any) => row.role === "tool");
      const toolCall = body.tools?.length && !toolResult;
      const message = toolCall
        ? { role: "assistant", content: null, tool_calls: [{ id: "call_fixture", type: "function", function: { name: "lookup", arguments: '{"city":"fixture-city"}' } }] }
        : { role: "assistant", content: toolResult ? `result:${toolResult.content}` : `answer-${owner}` };
      if (body.stream) {
        const encoder = new TextEncoder();
        const hold = body.messages?.some((row: any) => row.content === "hold-stream");
        return new Response(new ReadableStream({
          async start(controller) {
            if (hold) {
              req.signal.addEventListener("abort", () => { cancelled = true; }, { once: true });
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 1, model: "fixture-model", choices: [{ index: 0, delta: message, finish_reason: null }] })}\n\n`));
              return;
            }
            for (const event of [
              { id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 1, model: "fixture-model", choices: [{ index: 0, delta: toolCall ? { ...message, tool_calls: message.tool_calls!.map(call => ({ ...call, index: 0 })) } : message, finish_reason: null }] },
              { id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 1, model: "fixture-model", choices: [{ index: 0, delta: {}, finish_reason: toolCall ? "tool_calls" : "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } },
            ]) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        }), { headers: { "content-type": "text/event-stream" } });
      }
      return Response.json({ id: "chatcmpl-fixture", object: "chat.completion", created: 1, model: "fixture-model", choices: [{ index: 0, message, finish_reason: toolCall ? "tool_calls" : "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } });
    },
  });
  servers.push(server);
  return `http://127.0.0.1:${server.port}/v1`;
}

async function engine(owner: string) {
  const root = await mkdtemp(join(tmpdir(), "pointer-engine-test-"));
  roots.push(root);
  const initialConfig = {
    defaultProvider: "fixture",
    providers: { fixture: { adapter: "openai-chat", baseUrl: upstream(owner), apiKey: `fixture-${owner}`, models: ["fixture-model"], allowPrivateNetwork: true } },
  };
  const process = await EngineProcess.start(root, initialConfig);
  engines.push(process);
  return {
    root, process, initialConfig,
    async request(path: string, body: object) {
      return process.inference(path, { method: "POST", headers: { "content-type": "application/json", "authorization": "Bearer ptr_fixture_must_not_leak", "x-api-key": "ptr_fixture_must_not_leak" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    },
  };
}

describe("pinned OpenCodex HTTP engine", () => {
  // The engine seals video handles to its loopback admission and a key in its own
  // home, so an idle engine retired between creating a job and reading it is no loss.
  test("a video job made before an engine restart can still be read after it, and only media paths are added", async () => {
    const seen: string[] = [];
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
      const path = new URL(req.url).pathname;
      seen.push(`${req.method} ${path}`);
      if (path.endsWith("/models")) return Response.json({ object: "list", data: [{ id: "studio-video-1", object: "model" }] });
      if (req.method === "POST" && path.endsWith("/videos")) {
        expect(((await req.json()) as { model?: string }).model).toBe("studio-video-1");
        return Response.json({ id: "vid_fixture", object: "video", status: "queued", progress: 0, created_at: 1 });
      }
      if (path.endsWith("/videos/vid_fixture")) return Response.json({ id: "vid_fixture", object: "video", status: "completed", progress: 100, created_at: 1 });
      return Response.json({ error: { message: "unexpected" } }, { status: 404 });
    } });
    servers.push(server);
    const root = await mkdtemp(join(tmpdir(), "pointer-engine-test-")); roots.push(root);
    const initialConfig = { defaultProvider: "studio", providers: { studio: { adapter: "openai-chat",
      baseUrl: `http://127.0.0.1:${server.port}/v1`, apiKey: "fixture-video", allowPrivateNetwork: true, videoApi: "openai" } } };
    const first = await EngineProcess.start(root, initialConfig); engines.push(first);
    const created = await first.inference("/v1/videos", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "studio/studio-video-1", prompt: "a lighthouse at dusk" }) });
    expect(created.status).toBe(200);
    const job = await created.json() as { id: string; status: string };
    expect(job.id).toMatch(/^video_ocx_[A-Za-z0-9_-]+$/);
    await first.stop();
    const restarted = await EngineProcess.start(root, initialConfig); engines.push(restarted);
    const read = await restarted.inference(`/v1/videos/${job.id}`, { method: "GET" });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ id: job.id, status: "completed", progress: 100 });
    expect(seen).toContain("GET /v1/videos/vid_fixture");
    // A video job is read only through its own handle; no other GET and no other subpath reaches the engine.
    await expect(restarted.inference("/v1/videos/vid_fixture", { method: "GET" })).rejects.toThrow("Unsupported engine inference route");
    await expect(restarted.inference(`/v1/videos/${job.id}/../../api/config`, { method: "GET" })).rejects.toThrow("Unsupported engine inference route");
    await expect(restarted.inference("/v1/chat/completions", { method: "GET" })).rejects.toThrow("Unsupported engine inference route");
    await expect(restarted.inference("/v1/videos", { method: "DELETE" })).rejects.toThrow("Unsupported engine inference route");
    // No method means GET, as fetch sends it: a job list is not a route.
    await expect(restarted.inference("/v1/videos")).rejects.toThrow("Unsupported engine inference route");
  }, 30000);
  test('supported request IDs and log attempts correlate to the actual owner process generation',async()=>{
    const service=await engine('diagnostic-correlation');
    const before=service.process.observation();
    // Since 2.100 the engine names every inference request, Chat included; each
    // ID still matches exactly one request's log attempts, never a nearby row.
    const chat=await service.request('/v1/chat/completions',{model:'fixture/fixture-model',messages:[{role:'user',content:'hello'}]});
    const chatId=chat.headers.get('x-opencodex-request-id')!;
    expect(chatId).toMatch(/^ocx-[a-f0-9]{32}$/);await chat.text();
    const response=await service.request('/v1/responses',{model:'fixture/fixture-model',input:'hello',stream:true});
    const requestId=response.headers.get('x-opencodex-request-id')!;
    expect(requestId).toMatch(/^(?:[A-F0-9]{7}|ocx-[a-f0-9]{32})$/);await response.text();
    const logs=await (await service.process.management('/api/logs?limit=64')).json();
    const attempts=projectEngineAttempts(logs,requestId);
    expect(attempts).not.toBeNull();expect(attempts!.length).toBeGreaterThan(0);
    expect(attempts![0].sendCount).toBeGreaterThan(0);
    expect(chatId).not.toBe(requestId);
    expect(projectEngineAttempts(logs,chatId)).not.toBeNull();
    expect(service.process.observation().generation).toBe(before.generation);
    expect(before.exitCode).toBeNull();expect(before.signal).toBeNull();
    await service.process.stop();
    const exited=service.process.observation();expect(exited.exitCode!==null || exited.signal!==null).toBe(true);
    const restarted=await EngineProcess.start(service.root,service.initialConfig);engines.push(restarted);
    expect(restarted.observation().generation).not.toBe(before.generation);
  },15000);
  test('custom-tool compatibility preserves provider credentials and unrelated settings across restart', async () => {
    const service = await engine('compatibility');
    const path = '/api/providers/fixture/compatibility';
    expect(await (await service.process.management(path)).json()).toEqual({ supportsResponsesCustomTools: null });
    const invalid = await service.process.management(path, { method: 'PUT', body: JSON.stringify({ supportsResponsesCustomTools: false, apiKey: 'replacement' }) });
    expect(invalid.status).toBe(400);
    const saved = await service.process.management(path, { method: 'PUT', body: JSON.stringify({ supportsResponsesCustomTools: false }) });
    expect(saved.status).toBe(200); await saved.arrayBuffer();
    await service.process.stop();
    const restarted = await EngineProcess.start(service.root, service.initialConfig); engines.push(restarted);
    expect(await (await restarted.management(path)).json()).toEqual({ supportsResponsesCustomTools: false });
    const response = await restarted.inference('/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'fixture/fixture-model', messages: [{ role: 'user', content: 'hello' }] }) });
    expect(response.status).toBe(200); await response.arrayBuffer();
    expect(requests.at(-1)?.authorization).toBe('Bearer fixture-compatibility');
    const providers = await (await restarted.providers()).json() as any[];
    expect(providers.find(row => row.name === 'fixture')).toMatchObject({ adapter: 'openai-chat', models: ['fixture-model'], allowPrivateNetwork: true });
    const cleared = await restarted.management(path, { method: 'PUT', body: JSON.stringify({ supportsResponsesCustomTools: null }) });
    expect(cleared.status).toBe(200); await cleared.arrayBuffer();
    expect(await (await restarted.management(path)).json()).toEqual({ supportsResponsesCustomTools: null });
  }, 60000);
  test('provider compatibility edits leave every presentation-only editor key out of the round trip', async () => {
    const root = await mkdtemp(join(tmpdir(), "pointer-engine-test-")); roots.push(root);
    // A forward row makes the engine add a presentation-only key to /api/config.
    const initialConfig = { defaultProvider: "fixture", providers: {
      fixture: { adapter: "openai-chat", baseUrl: upstream("presentation"), apiKey: "fixture-presentation", models: ["fixture-model"], allowPrivateNetwork: true },
      openai: { adapter: "openai-responses", authMode: "forward", baseUrl: "https://chatgpt.com/backend-api/codex" },
    } };
    const process = await EngineProcess.start(root, initialConfig); engines.push(process);
    const path = '/api/providers/fixture/compatibility';
    const saved = await process.management(path, { method: 'PUT', body: JSON.stringify({ supportsResponsesCustomTools: true }) });
    expect(saved.status).toBe(200); await saved.arrayBuffer();
    expect(await (await process.management(path)).json()).toEqual({ supportsResponsesCustomTools: true });
    const providers = await (await process.providers()).json() as any[];
    expect(providers.find(row => row.name === 'openai')).toMatchObject({ authMode: 'forward' });
  });
  test('provider model controls use upstream validation and survive a restart', async()=>{
    const service=await engine('model-controls');
    const change=async(path:string,body:object)=>{
      const response=await service.process.management(path,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
      const value=await response.json();expect(response.status).toBe(200);return value;
    };
    await change('/api/model-settings',{provider:'fixture',modelId:'fixture-model',contextWindow:65536,inputModalities:['text','image'],reasoningEfforts:['low','high'],defaultReasoningEffort:'low'});
    await change('/api/providers/fixture/model-display-names',{modelId:'fixture-model',displayName:'Saved model name'});
    await change('/api/providers/fixture/model-costs',{modelId:'fixture-model',cost:{input:1,output:2,cacheRead:0.1,cacheWrite:1.25}});
    const added=await service.process.management('/api/custom-models',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({provider:'fixture',modelId:'endpoint-extra',displayName:'Endpoint model'})});
    expect(added.status).toBe(201);const custom=await added.json() as {id:string};
    const rejected=await service.process.management('/api/model-settings',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({provider:'fixture',modelId:'fixture-model',contextWindow:-1})});
    expect(rejected.status).toBe(400);await rejected.body?.cancel();
    await service.process.stop();
    const restarted=await EngineProcess.start(service.root,service.initialConfig);engines.push(restarted);
    const models=await (await restarted.management('/api/models')).json() as Array<{id:string;displayName?:string;contextWindow?:number}>;
    expect(models.find(row=>row.id==='fixture-model')).toMatchObject({displayName:'Saved model name',contextWindow:65536});
    expect(models.some(row=>row.id==='endpoint-extra')).toBe(true);
    expect(await (await restarted.management('/api/providers/fixture/model-costs')).json()).toMatchObject({modelCosts:{'fixture-model':{input:1,output:2}}});
    const removed=await restarted.management('/api/custom-models/'+custom.id,{method:'DELETE'});expect(removed.status).toBe(200);await removed.body?.cancel();
  },60000);
  test("an empty owner can manage connections without receiving engine administration", async () => {
    const root = await mkdtemp(join(tmpdir(), "pointer-engine-connect-test-"));
    roots.push(root);
    const process = await EngineProcess.start(root, { providers: {}, defaultProvider: "openai" });
    engines.push(process);
    const created = await process.management("/api/providers", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "fixture", setDefault: true, provider: {
        adapter: "openai-chat", baseUrl: upstream("connected"), apiKey: "fixture-connected",
        models: ["fixture-model"], allowPrivateNetwork: true,
      } }),
    });
    expect(created.status).toBe(200);
    await created.arrayBuffer();
    const listed = await process.providers();
    const text = await listed.text();
    expect(listed.status).toBe(200);
    expect(text).toContain('"fixture"');
    expect(text).not.toContain("fixture-connected");
    const response = await process.inference("/v1/chat/completions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture/fixture-model", messages: [{ role: "user", content: "hello" }] }),
    });
    expect(response.status).toBe(200);
    expect(JSON.stringify(await response.json())).toContain("answer-connected");
    for (const [path, method] of [
      ["/api/config", "PUT"], ["/api/keys/reveal", "POST"],
      ["/api/providers", "PUT"], ["/api/providers/../config", "GET"],
      ["/api/providers%2f..%2fconfig", "GET"], ["/api/providers/keychain", "POST"],
      ["/api/oauth/accounts/import", "POST"],
    ]) await expect(process.management(path!, { method })).rejects.toThrow("Unsupported engine management operation");
  }, 60000);

  test("separate owner processes retain separate credentials and state", async () => {
    const first = await engine("first");
    const second = await engine("second");
    for (const [owner, service] of [["first", first], ["second", second]] as const) {
      const response = await service.request("/v1/chat/completions", { model: "fixture/fixture-model", messages: [{ role: "user", content: "hello" }], stream: false });
      const payload = await response.json() as any;
      expect(response.status).toBe(200);
      expect(payload.choices[0].message.content).toBe(`answer-${owner}`);
      expect(requests.find(row => row.owner === owner)?.authorization).toBe(`Bearer fixture-${owner}`);
      const config = await readFile(join(service.root, "opencodex", "config.json"), "utf8");
      expect(config).toContain(`fixture-${owner}`);
      expect(config).not.toContain(`fixture-${owner === "first" ? "second" : "first"}`);
    }
  }, 60000);

  test("Responses and Messages stream through the same upstream engine", async () => {
    const service = await engine("stream");
    const responses = await service.request("/v1/responses", { model: "fixture/fixture-model", input: "hello", stream: true });
    expect(responses.status).toBe(200);
    const responseStream = await responses.text();
    expect(responseStream).toContain("response.output_text.delta");
    expect(responseStream).toContain("answer-stream");
    expect(responseStream).toContain("response.completed");
    const messages = await service.request("/v1/messages", { model: "fixture/fixture-model", max_tokens: 256, messages: [{ role: "user", content: "hello" }], stream: true });
    expect(messages.status).toBe(200);
    const messageStream = await messages.text();
    expect(messageStream).toContain("content_block_delta");
    expect(messageStream).toContain("answer-stream");
    expect(messageStream).toContain("message_stop");
  }, 60000);

  test("restart preserves upstream configuration; unsafe route and bind changes fail closed", async () => {
    const service = await engine("restart");
    const providers = await service.process.providers();
    expect(providers.status).toBe(200);
    expect(await providers.text()).not.toContain("fixture-restart");
    await expect(service.process.inference("/api/config")).rejects.toThrow("Unsupported engine inference route");
    await expect(service.process.inference("/v1/models/../../api/config")).rejects.toThrow("Unsupported engine inference route");
    await service.process.stop();
    const restarted = await EngineProcess.start(service.root, { providers: {}, defaultProvider: "unwanted" });
    engines.push(restarted);
    const response = await restarted.inference("/v1/chat/completions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture/fixture-model", messages: [{ role: "user", content: "hello" }] }),
    });
    expect(response.status).toBe(200);
    expect((await response.json() as any).choices[0].message.content).toBe("answer-restart");
    await restarted.stop();
    const configPath = join(service.root, "opencodex", "config.json");
    const saved = JSON.parse(await readFile(configPath, "utf8"));
    saved.hostname = "0.0.0.0";
    await writeFile(configPath, JSON.stringify(saved));
    await expect(EngineProcess.start(service.root, service.initialConfig)).rejects.toThrow("managed process boundary");
  }, 60000);

  test("tool call/result continuation preserves correlation and payload", async () => {
    const service = await engine("tools");
    const first = await service.request("/v1/responses", {
      model: "fixture/fixture-model", input: "Look up the fixture city", stream: false, store: true,
      tools: [{ type: "function", name: "lookup", parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } }],
    });
    expect(first.status).toBe(200);
    const payload = await first.json() as any;
    const call = payload.output.find((row: any) => row.type === "function_call");
    expect(call.name).toBe("lookup");
    expect(JSON.parse(call.arguments)).toEqual({ city: "fixture-city" });
    const continued = await service.request("/v1/responses", {
      model: "fixture/fixture-model", previous_response_id: payload.id,
      input: [{ type: "function_call_output", call_id: call.call_id, output: "nonce-482-731" }], stream: false,
    });
    expect(continued.status).toBe(200);
    expect(JSON.stringify(await continued.json())).toContain("result:nonce-482-731");
    expect(requests.at(-1)?.body.messages).toContainEqual({ role: "tool", tool_call_id: call.call_id, content: "nonce-482-731" });
  }, 60000);

  test("public continuations are bound to their instance and streaming usage survives projection", async () => {
    const service = await engine("scoped");
    const firstScope = new ContinuationScope("fixture-only-secret", "owner", "first-app");
    const secondScope = new ContinuationScope("fixture-only-secret", "owner", "second-app");
    const otherOwner = new ContinuationScope("fixture-only-secret", "other-owner", "first-app");
    const usage: unknown[] = [];
    const first = await projectEngineResponse(await service.request("/v1/responses", {
      model: "fixture/fixture-model", input: "hello", stream: false, store: true,
    }), firstScope, value => usage.push(value));
    const payload = await first.json() as any;
    expect(payload.id).toStartWith("resp_ptr_");
    expect(() => secondScope.decode(payload.id)).toThrow("Invalid continuation");
    expect(() => otherOwner.decode(payload.id)).toThrow("Invalid continuation");
    expect(() => firstScope.decode(firstScope.decode(payload.id))).toThrow("Invalid continuation");
    const continued = await service.request("/v1/responses", {
      model: "fixture/fixture-model", previous_response_id: firstScope.decode(payload.id), input: "next", stream: true,
    });
    const projected = await projectEngineResponse(continued, firstScope, value => usage.push(value));
    const stream = await projected.text();
    expect(stream).toContain("response.completed");
    expect(stream).toContain("resp_ptr_");
    expect(stream).toContain("answer-scoped");
    expect(usage).toHaveLength(2);
    expect(usage.at(-1)).toMatchObject({ input: 3, output: 2, complete: true, failed: false, cancelled: false });
  }, 60000);

  test("Gemini ingress uses engine Responses with streamed tools and a matching tool result", async () => {
    const service = await engine("gemini");
    const contents = [{ role: "user", parts: [{ text: "Look up fixture-city" }] }];
    const declarations = [{ functionDeclarations: [{ name: "lookup", parameters: {
      type: "OBJECT", properties: { city: { type: "STRING" } }, required: ["city"],
    } }] }];
    const request = googleEngineRequest({ contents, tools: declarations }, "fixture/fixture-model", true);
    const response = await googleEngineResponse(await service.request("/v1/responses", request), "Public model", "fixture-gemini");
    const stream = await response.text();
    expect(stream).toContain('"functionCall"');
    expect(stream).toContain('"name":"lookup"');
    expect(stream).toContain('"city":"fixture-city"');
    expect(stream).toContain('"finishReason"');
    const events = stream.split("\n\n").filter(row => row.startsWith("data: ")).map(row => JSON.parse(row.slice(6)));
    const call = events.flatMap(event => event.candidates?.flatMap((candidate: any) => candidate.content?.parts ?? []) ?? []).find((part: any) => part.functionCall)?.functionCall;
    expect(call?.id).toBe("call_fixture");
    const continued = googleEngineRequest({ contents: [...contents,
      { role: "model", parts: [{ functionCall: call }] },
      { role: "user", parts: [{ functionResponse: { id: call.id, name: call.name, response: { result: "gemini-nonce-17" } } }] },
    ], tools: declarations }, "fixture/fixture-model", false);
    const result = await googleEngineResponse(await service.request("/v1/responses", continued), "Public model", "fixture-gemini-next");
    expect(result.status).toBe(200);
    expect(JSON.stringify(await result.json())).toContain("gemini-nonce-17");
    expect(requests.at(-1)?.body.messages.some((row: any) => row.role === "tool" && row.tool_call_id === call.id)).toBe(true);
  }, 60000);

  test("a forced tool on a Claude model that takes none is refused with a clear answer, and becomes auto for OpenCode 1", async () => {
    const sent: any[] = [];
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
      if (req.method !== "POST") return Response.json({ data: [{ id: "claude-opus-5-6", type: "model" }] });
      sent.push(await req.json());
      const events = [
        { type: "message_start", message: { id: "msg_fixture", type: "message", role: "assistant", model: "claude-opus-5-6", content: [], stop_reason: null, usage: { input_tokens: 3, output_tokens: 0 } } },
        { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_fixture", name: "answer", input: {} } },
        { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"text":"yes"}' } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 2 } },
        { type: "message_stop" },
      ];
      return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
        { headers: { "content-type": "text/event-stream" } });
    } });
    servers.push(server);
    const root = await mkdtemp(join(tmpdir(), "pointer-engine-test-")); roots.push(root);
    const service = await EngineProcess.start(root, { defaultProvider: "claude", providers: { claude: { adapter: "anthropic",
      baseUrl: `http://127.0.0.1:${server.port}`, apiKey: "fixture-claude", models: ["claude-opus-5-6"], allowPrivateNetwork: true } } });
    engines.push(service);
    const scope = new ContinuationScope("fixture-secret", "owner", "app");
    const parameters = { type: "object", properties: { text: { type: "string" } }, required: ["text"] };
    const ask = (path: string, agent: string) => service.inference(path, { method: "POST",
      headers: scope.requestHeaders(new Headers({ "content-type": "application/json", "user-agent": agent })),
      body: JSON.stringify(path === "/v1/messages"
        ? { model: "claude/claude-opus-5-6", max_tokens: 64, stream: true, messages: [{ role: "user", content: "hello" }],
          tools: [{ name: "answer", input_schema: parameters }], tool_choice: { type: "tool", name: "answer" } }
        : { model: "claude/claude-opus-5-6", stream: true, messages: [{ role: "user", content: "hello" }],
          tools: [{ type: "function", function: { name: "answer", parameters } }], tool_choice: "required" }),
      signal: AbortSignal.timeout(15000) });
    for (const path of ["/v1/chat/completions", "/v1/messages"]) {
      sent.length = 0;
      const refused = await projectEngineResponse(await ask(path, "another-client/3.0"), null, () => {});
      expect(refused.status).toBe(400);
      // The advice to change an engine setting is left out: nobody can reach that setting here.
      expect((await refused.json() as any).error.message)
        .toMatch(/does not support a forced tool_choice\. Send tool_choice "auto" and ask for the tool in the prompt\.$/);
      expect(sent).toHaveLength(0);
      const answered = await ask(path, "opencode/1.19.6 (linux)");
      expect(answered.status).toBe(200);
      expect(await answered.text()).toContain("answer");
      expect(sent).toHaveLength(1);
      expect(sent[0].tool_choice?.type ?? "auto").toBe("auto");
    }
  });

  test("one conversation keeps one session at Command Code and OpenCode Go, also when only the body names it", async () => {
    const seen: { host: string; session: string | null }[] = [];
    let failOnce = false;
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
      const host = req.headers.get("x-fixture-host")!;
      if (req.method !== "POST") return Response.json({ object: "list", data: [{ id: "fixture-model", object: "model" }] });
      seen.push({ host, session: req.headers.get(host === "api.commandcode.ai" ? "commandcode-session-id" : "x-opencode-session") });
      await req.text();
      if (failOnce) { failOnce = false; return Response.json({ error: { message: "try again" } }, { status: 503, headers: { "retry-after": "0" } }); }
      const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: "chatcmpl-fixture", object: "chat.completion.chunk",
        created: 1, model: "fixture-model", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      return new Response(chunk({ role: "assistant", content: "answer" }, null) + chunk({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    } });
    servers.push(server);
    const root = await mkdtemp(join(tmpdir(), "pointer-engine-test-")); roots.push(root);
    // Both providers are known by their real addresses, so the engine runs with those two hosts answered here.
    const redirect = join(root, "redirect.ts"), command = join(root, "bun-with-redirect");
    await writeFile(redirect, `const real = globalThis.fetch;
globalThis.fetch = Object.assign((input: any, init?: any) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (!["api.commandcode.ai", "opencode.ai"].includes(url.hostname)) return real(input, init);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set("x-fixture-host", url.hostname);
  const target = "http://127.0.0.1:${server.port}" + url.pathname;
  return input instanceof Request ? real(new Request(target, new Request(input, { ...init, headers }))) : real(target, { ...init, headers });
}, real);\n`);
    await writeFile(command, `#!/bin/sh\nexec '${process.execPath}' --preload '${redirect}' "$@"\n`, { mode: 0o700 });
    const bun = process.execPath;
    let service: EngineProcess;
    try {
      process.execPath = command;
      service = await EngineProcess.start(join(root, "state"), { defaultProvider: "command", providers: {
        command: { adapter: "openai-chat", baseUrl: "https://api.commandcode.ai/provider/v1", apiKey: "fixture-command", models: ["fixture-model"] },
        "opencode-go": { adapter: "openai-chat", baseUrl: "https://opencode.ai/zen/go/v1", apiKey: "fixture-go", models: ["fixture-model", "second-model"] },
      } });
    } finally { process.execPath = bun; }
    engines.push(service);
    const scope = new ContinuationScope("fixture-secret", "owner", "app");
    /** The sessions the provider saw for one request. */
    const sessions = async (provider: string, path: string, body: Record<string, unknown>, headers: Record<string, string> = {}) => {
      seen.length = 0;
      const response = await service.inference("/v1" + path, { method: "POST", signal: AbortSignal.timeout(15000),
        headers: scope.requestHeaders(new Headers({ "content-type": "application/json", ...headers }), path, body),
        body: JSON.stringify({ model: `${provider}/fixture-model`, stream: true, ...body }) });
      expect([response.status, await response.text()]).toEqual([200, expect.stringContaining("answer")]);
      expect(seen.length).toBeGreaterThan(0);
      return [...new Set(seen.map(row => row.session))];
    };
    const messages = (content: string) => ({ messages: [{ role: "user", content }] });
    for (const provider of ["command", "opencode-go"]) {
      const chat = async (content: string, key?: string, headers?: Record<string, string>) =>
        await sessions(provider, "/chat/completions", { ...messages(content), ...(key ? { prompt_cache_key: key } : {}) }, headers);
      const first = await chat("first", "chat-1");
      expect(first).toEqual([expect.stringMatching(/^\S{16,}$/)]);
      expect(await chat("second", "chat-1")).toEqual(first);
      expect(await chat("first", "chat-2")).not.toEqual(first);
      const input = (content: string) => sessions(provider, "/responses", { input: content, prompt_cache_key: "chat-1" });
      expect(await input("first")).toEqual(await input("second"));
      const claude = (content: string, turn: string) => sessions(provider, "/messages", { ...messages(content), max_tokens: 64,
        metadata: { user_id: JSON.stringify({ session_id: "s-1", tk: turn }) } });
      expect(await claude("first", "turn-1")).toEqual(await claude("second", "turn-2"));
      // A header, as before; and with nothing that names a conversation each request has a session of its own.
      expect(await chat("first", undefined, { "x-opencode-session": "crew" })).toEqual(await chat("second", "chat-1", { "x-opencode-session": "crew" }));
      const alone = await chat("alone");
      expect(alone).toEqual([expect.stringMatching(/^\S{16,}$/)]);
      expect(await chat("alone")).not.toEqual(alone);
    }
    // A model group that goes on to its next entry stays in that turn's session.
    const group = await service.management("/api/combos", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({
      id: "fixture-group", combo: { strategy: "failover", targets: ["fixture-model", "second-model"].map(model => ({ provider: "opencode-go", model })) } }) });
    expect(group.status).toBe(200);
    await group.text();
    failOnce = true;
    const turn = await sessions("combo", "/chat/completions", { ...messages("again"), model: "combo/fixture-group" });
    expect(seen.length).toBe(2);
    expect(turn).toEqual([expect.stringMatching(/^\S{16,}$/)]);
  });

  test("provider errors stay failures and cancelled streams release the upstream", async () => {
    const service = await engine("failure");
    const refused = await service.request("/v1/responses", { model: "fixture/fixture-model", input: "force-provider-error", stream: false });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(await refused.json())).not.toContain('"status":"completed"');
    const controller = new AbortController();
    const response = await service.process.inference("/v1/responses", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture/fixture-model", input: "hold-stream", stream: true }), signal: controller.signal,
    });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    controller.abort();
    await reader.cancel().catch(() => {});
    for (let attempt = 0; attempt < 40 && !cancelled; attempt++) await Bun.sleep(50);
    expect(cancelled).toBe(true);
  }, 60000);

  test("bounded pool holds capacity until a stream ends and preserves evicted owner state", async () => {
    const root = await mkdtemp(join(tmpdir(), "pointer-engine-pool-test-"));
    roots.push(root);
    const pool = new EnginePool(root, 1);
    pools.push(pool);
    const config = (owner: string) => ({ defaultProvider: "fixture", providers: {
      fixture: { adapter: "openai-chat", baseUrl: upstream(owner), apiKey: `fixture-${owner}`, models: ["fixture-model"], allowPrivateNetwork: true },
    } });
    const firstConfig = config("pool-first");
    const secondConfig = config("pool-second");
    const request = (engine: EngineProcess, input: string) => engine.inference("/v1/responses", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "fixture/fixture-model", input, stream: true }),
    });
    const held = await pool.run("owner-first", firstConfig, engine => request(engine, "hold-stream"));
    expect(held.status).toBe(200);
    await expect(pool.run("owner-second", secondConfig, engine => request(engine, "hello"))).rejects.toBeInstanceOf(EngineCapacityError);
    await held.body!.cancel();
    pool.hold("owner-first", "login:fixture", 60000);
    await expect(pool.run("owner-second", secondConfig, engine => request(engine, "hello"))).rejects.toBeInstanceOf(EngineCapacityError);
    pool.releaseHold("owner-first", "login:fixture");
    const second = await pool.run("owner-second", secondConfig, engine => request(engine, "hello"));
    expect(await second.text()).toContain("answer-pool-second");
    const firstAgain = await pool.run("owner-first", { providers: {}, defaultProvider: "unwanted" }, engine => request(engine, "hello"));
    expect(await firstAgain.text()).toContain("answer-pool-first");
  }, 60000);
});
