import { expect, it } from "@effect/vitest";
import { NodeHttpServer } from "@effect/platform-node";
import {
  EnvironmentId,
  OrchestratorMcpFailure,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";
import * as ServerSettings from "../serverSettings.ts";
import * as MacCalendar from "../calendar/MacCalendar.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as McpToolAccessTestkit from "./McpToolAccess.testkit.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";

// Fork-only tests, kept out of McpHttpServer.test.ts so upstream changes there don't conflict.
// The helpers they share are copies: importing a test file would register its tests again.
const environmentId = EnvironmentId.make("environment-mcp-test");

it.effect("lists and runs only the sealed set for a sealed load, whatever it asks for", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const scope: McpInvocationContext.McpThreadInvocationScope = {
        environmentId,
        requestNamespace: "homeToken",
        thread: {
          threadId: ThreadId.make("thread-home"),
          providerSessionId: "homeToken",
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        },
        client: undefined,
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };
      const tool = (name: string) =>
        Tool.make(name, {
          description: name,
          success: Schema.Struct({}),
          failure: OrchestratorMcpFailure,
          failureMode: "return",
        });
      const HomeToolkit = Toolkit.make(
        tool("t3_bot"),
        tool("t3_thread_read"),
        tool("schedule_task"),
        tool("task_status"),
      );
      const reads = McpToolAccess.reads(() => Effect.succeed({}));
      const serverLayer = McpHttpServer.layerMcpTransport(
        Layer.mergeAll(
          McpHttpServer.toolkitRegistration(
            HomeToolkit,
            McpToolAccess.toLayer(HomeToolkit, {
              t3_bot: reads,
              t3_thread_read: reads,
              schedule_task: reads,
              task_status: reads,
            }),
          ),
          McpHttpServer.layerToolSearch,
          McpHttpServer.layerSealedLoadTools,
        ),
      ).pipe(
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
        Layer.provide(
          Layer.mock(McpSessionRegistry.McpSessionRegistry)({
            resolve: (token) => Effect.succeed(token === "homeToken" ? scope : undefined),
          }),
        ),
      );
      yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.build,
      );
      const httpClient = yield* HttpClient.HttpClient;
      const session = (sealed: boolean) =>
        Effect.gen(function* () {
          const headers = {
            accept: "application/json, text/event-stream",
            authorization: "Bearer homeToken",
            ...(sealed ? { [McpInvocationContext.SEALED_LOAD_HEADER]: "1" } : {}),
          };
          const initialize = yield* httpClient.post("/mcp", {
            headers,
            body: HttpBody.text(
              `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
              "application/json",
            ),
          });
          const rpc = (method: string, params: object) =>
            httpClient
              .post("/mcp", {
                headers: {
                  ...headers,
                  "mcp-session-id": initialize.headers["mcp-session-id"]!,
                  "mcp-protocol-version": "2025-06-18",
                },
                body: HttpBody.text(
                  JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
                  "application/json",
                ),
              })
              .pipe(
                Effect.flatMap((response) => response.text),
                Effect.map(
                  (text) =>
                    JSON.parse(text.replace(/^[\s\S]*?data: /u, "")) as {
                      readonly result?: {
                        readonly tools?: ReadonlyArray<{ readonly name: string }>;
                        readonly structuredContent?: unknown;
                      };
                      readonly error?: { readonly message: string };
                    },
                ),
              );
          return {
            listed: rpc("tools/list", {}).pipe(
              Effect.map((body) => (body.result?.tools ?? []).map((listed) => listed.name).sort()),
            ),
            call: (name: string) => rpc("tools/call", { name, arguments: {} }),
          };
        });

      const sealed = yield* session(true);
      expect(yield* sealed.listed).toEqual(["t3_bot", "t3_thread_read"]);
      expect((yield* sealed.call("t3_bot")).result?.structuredContent).toEqual({});
      for (const name of ["schedule_task", "task_status", "tool_search", "tool_call"]) {
        const refused = yield* sealed.call(name);
        expect(refused.result?.structuredContent, name).toBeUndefined();
        expect(JSON.stringify(refused), name).toContain(name);
      }
      const plain = yield* session(false);
      expect(yield* plain.listed).toEqual([
        "schedule_task",
        "t3_bot",
        "t3_thread_read",
        "task_status",
      ]);
      expect((yield* plain.call("schedule_task")).result?.structuredContent).toEqual({});
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("serves the calendar tool only on a thread's Calendar (this Mac) session", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const reads: Array<string> = [];
      let writable = false;
      const scopes = new Map<string, McpInvocationContext.McpThreadInvocationScope>([
        [
          "threadToken",
          {
            environmentId,
            requestNamespace: "threadToken",
            thread: {
              threadId: ThreadId.make("thread-calendar"),
              providerSessionId: "threadToken",
              providerInstanceId: ProviderInstanceId.make("codex"),
            },
            client: undefined,
            capabilities: new Set(["orchestration"]),
            issuedAt: 1,
          },
        ],
      ]);
      const OtherToolkit = Toolkit.make(
        Tool.make("t3_thread_read", {
          description: "Reads a thread.",
          success: Schema.Struct({}),
          failure: OrchestratorMcpFailure,
          failureMode: "return",
        }),
      );
      const serverLayer = McpHttpServer.layerMcpTransport(
        Layer.mergeAll(
          McpHttpServer.toolkitRegistration(
            OtherToolkit,
            McpToolAccess.toLayer(OtherToolkit, {
              t3_thread_read: McpToolAccess.reads(() => Effect.succeed({})),
            }),
          ),
          McpHttpServer.layerCalendarToolkit,
        ),
      ).pipe(
        Layer.provide(
          Layer.mock(MacCalendar.MacCalendar)({
            canWrite: (caller) => Effect.succeed(writable && !caller.sealedLoad),
            listEvents: (caller) =>
              Effect.sync(() => {
                reads.push(caller.threadId);
                return { timeZone: "Europe/Berlin", calendars: [], events: [], truncated: false };
              }),
          }),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
        Layer.provide(
          Layer.mock(McpSessionRegistry.McpSessionRegistry)({
            resolve: (token) => Effect.succeed(scopes.get(token)),
          }),
        ),
        Layer.provide(
          Layer.succeed(McpHttpServer.McpClientAuthenticator)({
            authenticate: (request) =>
              Effect.succeed(
                request.headers.authorization === "Bearer clientToken"
                  ? {
                      environmentId,
                      requestNamespace: "clientToken",
                      thread: undefined,
                      client: { sessionId: "client", label: "Outside", access: "full-access" },
                      capabilities: new Set(["orchestration"]),
                      issuedAt: 1,
                    }
                  : undefined,
              ),
          }),
        ),
      );
      yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.build,
      );
      const httpClient = yield* HttpClient.HttpClient;
      const session = (token: string, toolset: string | undefined) =>
        Effect.gen(function* () {
          const headers = {
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${token}`,
            ...(toolset === undefined ? {} : { "t3-toolset": toolset }),
          };
          const initialize = yield* httpClient.post("/mcp", {
            headers,
            body: HttpBody.text(
              `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
              "application/json",
            ),
          });
          const rpc = (method: string, params: object) =>
            httpClient
              .post("/mcp", {
                headers: {
                  ...headers,
                  "mcp-session-id": initialize.headers["mcp-session-id"]!,
                  "mcp-protocol-version": "2025-06-18",
                },
                body: HttpBody.text(
                  JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
                  "application/json",
                ),
              })
              .pipe(
                Effect.flatMap((response) => response.text),
                Effect.map(
                  (text) =>
                    JSON.parse(
                      text
                        .split("\n")
                        .find((line) => line.startsWith("data: ") || line.startsWith("{"))!
                        .replace(/^data: /u, ""),
                    ) as {
                      result?: {
                        tools?: ReadonlyArray<{
                          name: string;
                          annotations?: { readOnlyHint?: boolean };
                        }>;
                        isError?: boolean;
                      };
                      error?: { message: string };
                    },
                ),
              );
          return {
            listed: rpc("tools/list", {}).pipe(
              Effect.map((body) => body.result?.tools?.map((tool) => tool.name) ?? []),
            ),
            tools: rpc("tools/list", {}).pipe(Effect.map((body) => body.result?.tools ?? [])),
            call: (name: string) =>
              rpc("tools/call", {
                name,
                arguments: name === "list_events" ? { start: "2026-11-18", end: "2026-11-19" } : {},
              }),
          };
        });

      // T3 Code's own server, as every thread loads it: no calendar tool, listed or called.
      const t3 = yield* session("threadToken", undefined);
      expect(yield* t3.listed).toEqual(["t3_thread_read"]);
      expect((yield* t3.call("list_events")).error?.message).toBe("Tool 'list_events' not found");
      // The granted calendar's server entry: only the calendar tool, marked read-only.
      const calendar = yield* session("threadToken", "calendar");
      expect(yield* calendar.listed).toEqual(["list_events"]);
      expect((yield* calendar.tools)[0]?.annotations?.readOnlyHint).toBe(true);
      expect((yield* calendar.call("t3_thread_read")).error?.message).toBe(
        "Tool 't3_thread_read' not found",
      );
      expect((yield* calendar.call("list_events")).result?.isError).toBe(false);
      expect(reads).toEqual(["thread-calendar"]);
      expect((yield* calendar.call("create_event")).error?.message).toBe(
        "Tool 'create_event' not found",
      );
      writable = true;
      expect((yield* calendar.listed).toSorted()).toEqual([
        "create_event",
        "delete_event",
        "list_events",
        "update_event",
      ]);
      expect(yield* t3.listed).toEqual(["t3_thread_read"]);
      expect(
        (yield* calendar.tools).find(({ name }) => name === "create_event")?.annotations
          ?.readOnlyHint,
      ).toBe(false);
      // An outside client never reaches it, whatever it sends.
      const outside = yield* session("clientToken", "calendar");
      expect(yield* outside.listed).toEqual([]);
      expect((yield* outside.call("list_events")).error?.message).toBe(
        "Tool 'list_events' not found",
      );
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
