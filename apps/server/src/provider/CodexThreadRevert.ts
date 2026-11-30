import type * as CodexSchema from "effect-codex-app-server/schema";
import type * as CodexClient from "effect-codex-app-server/client";
import * as CodexErrors from "effect-codex-app-server/errors";
import * as Effect from "effect/Effect";

type CodexRevertClient = Pick<CodexClient.CodexAppServerClient["Service"], "request">;

const repeatedCursorError = () =>
  CodexErrors.CodexAppServerRequestError.internalError(
    "Thread history pagination repeated a cursor.",
    undefined,
    { method: "thread/turns/list", operation: "decode-payload" },
  );

export const revertCodexThread = Effect.fn("revertCodexThread")(function* (
  client: CodexRevertClient,
  threadId: string,
  numTurns: number,
) {
  let remaining = numTurns;
  let beforeTurnId: string | undefined;
  let cursor: string | null = null;
  const visited = new Set<string | null>();
  while (remaining > 0) {
    if (visited.has(cursor)) {
      return yield* repeatedCursorError();
    }
    visited.add(cursor);
    const page: CodexSchema.V2ThreadTurnsListResponse = yield* client.request("thread/turns/list", {
      threadId,
      cursor,
      limit: Math.min(remaining, 100),
      sortDirection: "desc",
      itemsView: "summary",
    });
    for (const turn of page.data) {
      beforeTurnId = turn.id;
      if (--remaining === 0) break;
    }
    cursor = page.nextCursor ?? null;
    if (cursor === null) break;
  }

  return beforeTurnId === undefined
    ? yield* client.request("thread/read", { threadId, includeTurns: false })
    : yield* client.request("thread/revert", { threadId, beforeTurnId });
});

/**
 * Reverts every native turn newer than the newest surviving one in `keptTurnIds`; a retry reverts
 * nothing more. With none surviving, as after a Fresh, it reverts everything only when all turns
 * are in `revertedTurnIds`, and refuses to erase native history T3 never recorded.
 */
export const revertCodexThreadAfter = Effect.fn("revertCodexThreadAfter")(function* (
  client: CodexRevertClient,
  threadId: string,
  keptTurnIds: ReadonlySet<string>,
  expectedRevertedTurns: number,
  revertedTurnIds: ReadonlySet<string>,
) {
  let oldestRevertedTurnId: string | undefined;
  let reachedKeptTurn = false;
  let holdsUnrecordedTurn = false;
  let cursor: string | null = null;
  const visited = new Set<string | null>();
  while (!reachedKeptTurn) {
    if (visited.has(cursor)) {
      return yield* repeatedCursorError();
    }
    visited.add(cursor);
    const page: CodexSchema.V2ThreadTurnsListResponse = yield* client.request("thread/turns/list", {
      threadId,
      cursor,
      limit: Math.min(expectedRevertedTurns + 1, 100),
      sortDirection: "desc",
      itemsView: "summary",
    });
    for (const turn of page.data) {
      reachedKeptTurn = keptTurnIds.has(turn.id);
      if (reachedKeptTurn) break;
      oldestRevertedTurnId = turn.id;
      if (!revertedTurnIds.has(turn.id)) holdsUnrecordedTurn = true;
    }
    cursor = page.nextCursor ?? null;
    if (cursor === null) break;
  }

  if (!reachedKeptTurn && holdsUnrecordedTurn) {
    return yield* CodexErrors.CodexAppServerRequestError.internalError(
      `No kept turn is in Codex thread ${threadId}, and it holds turns T3 did not record.`,
      undefined,
      { method: "thread/turns/list", operation: "decode-payload" },
    );
  }
  return oldestRevertedTurnId === undefined
    ? yield* client.request("thread/read", { threadId, includeTurns: false })
    : yield* client.request("thread/revert", { threadId, beforeTurnId: oldestRevertedTurnId });
});

/** Rewind from the oldest recorded T3 turn still present in Codex's history. */
export const revertCodexThreadFromKnownTurns = Effect.fn("revertCodexThreadFromKnownTurns")(
  function* (client: CodexRevertClient, threadId: string, nativeTurnIds: ReadonlyArray<string>) {
    const remaining = new Set(nativeTurnIds);
    let beforeTurnId: string | undefined;
    let cursor: string | null = null;
    const visited = new Set<string | null>();
    while (remaining.size > 0) {
      if (visited.has(cursor)) return yield* repeatedCursorError();
      visited.add(cursor);
      const page: CodexSchema.V2ThreadTurnsListResponse = yield* client.request(
        "thread/turns/list",
        {
          threadId,
          cursor,
          limit: 100,
          sortDirection: "desc",
          itemsView: "summary",
        },
      );
      for (const turn of page.data) {
        if (remaining.delete(turn.id)) beforeTurnId = turn.id;
      }
      cursor = page.nextCursor ?? null;
      if (cursor === null) break;
    }

    return beforeTurnId === undefined
      ? yield* client.request("thread/read", { threadId, includeTurns: false })
      : yield* client.request("thread/revert", { threadId, beforeTurnId });
  },
);
