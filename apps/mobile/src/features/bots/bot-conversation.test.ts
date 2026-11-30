import { BotId, botHomeProjectId, IsoDateTime, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  botConversationDefaultProjectId,
  botConversationDraftProjectIds,
} from "./bot-conversation";

const botId = BotId.make("bot-1");
const ownHome = botHomeProjectId(botId);
const at = IsoDateTime.make("2026-12-01T00:00:00.000Z");

function context(projectId: ProjectId, detachedAt: IsoDateTime | null = null) {
  return {
    projectId,
    homeThreadId: ThreadId.make(`bot-home:${botId}:${projectId}`),
    attachedAt: at,
    detachedAt,
  };
}

function bot(input: {
  readonly projects?: ReadonlyArray<ReturnType<typeof context>>;
  readonly home?: (ReturnType<typeof context> & { readonly access: "read" | "full" }) | null;
  readonly archivedAt?: IsoDateTime | null;
}) {
  return {
    archivedAt: input.archivedAt ?? null,
    projects: input.projects ?? [],
    home: input.home ?? null,
  };
}

const api = ProjectId.make("api");
const web = ProjectId.make("web");

describe("botConversationDefaultProjectId", () => {
  it("starts in the Bot's own Home while it is open", () => {
    expect(
      botConversationDefaultProjectId(
        bot({ projects: [context(api)], home: { ...context(ownHome), access: "full" } }),
      ),
    ).toBe(ownHome);
  });

  it("starts in the first attached project without an open own Home", () => {
    expect(
      botConversationDefaultProjectId(
        bot({
          projects: [context(api, at), context(web)],
          home: { ...context(ownHome, at), access: "read" },
        }),
      ),
    ).toBe(web);
  });

  it("offers nothing for an archived Bot or one without a place to talk", () => {
    expect(
      botConversationDefaultProjectId(bot({ projects: [context(api)], archivedAt: at })),
    ).toBeNull();
    expect(botConversationDefaultProjectId(bot({}))).toBeNull();
  });
});

describe("botConversationDraftProjectIds", () => {
  it("offers the Bot's attached projects, then its own Home", () => {
    expect(
      botConversationDraftProjectIds(
        bot({
          projects: [context(api), context(web, at)],
          home: { ...context(ownHome), access: "full" },
        }),
        api,
      ),
    ).toEqual([api, ownHome]);
  });

  it("keeps the draft's own project until the Bot loads", () => {
    expect(botConversationDraftProjectIds(null, ownHome)).toEqual([ownHome]);
  });
});
