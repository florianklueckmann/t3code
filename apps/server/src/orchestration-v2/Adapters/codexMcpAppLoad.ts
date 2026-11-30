import { Semaphore, type Effect } from "effect";

interface CodexLoad {
  readonly seal: string;
  readonly mcp: string | null;
}

/**
 * What an MCP App request does with its thread. A release drops the thread's event subscription
 * at once, and Codex keeps a loaded thread's config, so a thread with a turn is never reloaded:
 * a changed policy is refused until the turn ends.
 */
export const codexMcpAppLoadDecision = (
  loaded: CodexLoad | "unknown",
  wanted: CodexLoad,
  turnActive: boolean,
): "serve" | "reload" | "refuse" =>
  loaded !== "unknown" && loaded.seal === wanted.seal && loaded.mcp === wanted.mcp
    ? "serve"
    : turnActive
      ? "refuse"
      : "reload";

/** One permit per key, so concurrent requests on one thread decide and run its reload once. */
export const makeKeyedLock = () => {
  const locks = new Map<string, Semaphore.Semaphore>();
  return <A, E, R>(key: string, effect: Effect.Effect<A, E, R>) => {
    let lock = locks.get(key);
    if (lock === undefined) {
      lock = Semaphore.makeUnsafe(1);
      locks.set(key, lock);
    }
    return lock.withPermit(effect);
  };
};
