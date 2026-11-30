import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { BotId, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { resolveDraggedActiveOrder } from "./SidebarFork";

const settings = vi.hoisted(() => ({ threadGroupsEnabled: true }));
vi.mock("../../state/entities", () => ({
  readEnvironmentThreadGroupsEnabled: () => settings.threadGroupsEnabled,
  useServerConfigs: () => new Map(),
}));

describe("resolveDraggedActiveOrder", () => {
  it("previews a pinned thread joining a group where the focused list will show it", () => {
    const environmentId = EnvironmentId.make("environment-local");
    const group = { id: "G", name: "G" };
    const thread = (id: string, overrides: Partial<EnvironmentThreadShell>) =>
      ({
        ...makeThreadFixture({ id: ThreadId.make(id), environmentId }),
        ...overrides,
      }) as EnvironmentThreadShell;
    // x is newer than g1. Both are the focused Bot's.
    const activeThreads = [
      thread("x", { botId: BotId.make("bot-1"), activeOrderKey: "b" }),
      thread("g1", { botId: BotId.make("bot-1"), activeOrderKey: "c", group }),
    ];
    const pinned = thread("dropped", { pinnedAt: "2026-01-01T00:00:00.000Z" });
    const preview = () =>
      resolveDraggedActiveOrder({
        drag: { activeKey: "dropped", occurredAt: "2026-12-08T00:00:00.000Z", targetGroup: "G" },
        threadByKey: new Map([...activeThreads, pinned].map((entry) => [entry.id, entry])),
        activeThreads,
        workingShelfEnabled: false,
        botFocus: { environmentId, botId: BotId.make("bot-1") },
        observedReturnAt: () => undefined,
        threadKey: (entry) => entry.id,
      });

    // The dropped thread is newest, so G takes its place before the focus sorts g1 first.
    expect(preview()).toEqual(["g1", "dropped", "x"]);
    // With groups off on its machine the drop joins no group, so it sorts back in by time.
    settings.threadGroupsEnabled = false;
    expect(preview()).toEqual(["x", "g1", "dropped"]);
  });
});
