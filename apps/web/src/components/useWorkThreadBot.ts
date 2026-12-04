import { useAtomValue } from "@effect/atom-react";
import type { WorkThreadChanges } from "@t3tools/client-runtime/state/server";
import type { BotId, BotSummary, EnvironmentId } from "@t3tools/contracts";

import { serverEnvironment } from "../state/server";

/** The Bot whose Home, conversation or task work thread this is; ordinary threads never load Bot data. */
export function useThreadBot(thread: {
  readonly environmentId: EnvironmentId;
  readonly id: string;
  readonly botId?: BotId;
}): BotSummary | null {
  return useAtomValue(serverEnvironment.threadBot(thread));
}

/** "none" while this thread runs a No changes routine task, whatever its mode. */
export function useWorkThreadChanges(thread: {
  readonly environmentId: EnvironmentId;
  readonly id: string;
}): WorkThreadChanges {
  return useAtomValue(serverEnvironment.workThreadChanges(thread));
}
