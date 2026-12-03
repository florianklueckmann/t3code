import { BotId, botHomeProjectId, EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { botHomeFolders } from "./bot-home-folders";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const ada = { environmentId: local, bot: { id: BotId.make("ada"), name: "Ada" } };
const ownHome = botHomeProjectId(ada.bot.id);
const home = {
  environmentId: local,
  id: `bot-home:ada:${ownHome}`,
  projectId: ownHome,
  archivedAt: null,
};
const conversation = {
  environmentId: local,
  id: "thread-1",
  projectId: ownHome,
  archivedAt: null,
};

describe("botHomeFolders", () => {
  it("names a folder after the Bot once its own Home holds a conversation", () => {
    expect(
      botHomeFolders({ threads: [home, conversation], bots: [ada], environmentId: null }),
    ).toEqual([
      {
        key: `bot-home-folder:local:${ownHome}`,
        title: "Ada",
        environmentId: local,
        projectId: ownHome,
      },
    ]);
  });

  it("shows no folder for the Home alone or for archived conversations", () => {
    expect(botHomeFolders({ threads: [home], bots: [ada], environmentId: null })).toEqual([]);
    expect(
      botHomeFolders({
        threads: [home, { ...conversation, archivedAt: "2026-12-01T00:00:00.000Z" }],
        bots: [ada],
        environmentId: null,
      }),
    ).toEqual([]);
  });

  it("follows the environment filter and the thread's environment", () => {
    expect(botHomeFolders({ threads: [conversation], bots: [ada], environmentId: remote })).toEqual(
      [],
    );
    expect(
      botHomeFolders({
        threads: [{ ...conversation, environmentId: remote }],
        bots: [ada],
        environmentId: null,
      }),
    ).toEqual([]);
  });
});
