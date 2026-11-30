import { describe, expect, it } from "@effect/vitest";
import { BotId, botHomeProjectId, CommandId, type ProjectMutation } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { mutateProjectWithClone } from "./ProjectMutation.ts";

describe("mutateProjectWithClone", () => {
  it.effect.each(["project.create", "project.update", "project.delete"] as const)(
    "refuses %s on a Bot's hidden Home project before the service",
    (type) =>
      Effect.gen(function* () {
        const hidden = botHomeProjectId(BotId.make("companion"));
        const refused = yield* mutateProjectWithClone(
          {
            create: () => Effect.die("unused"),
            update: () => Effect.die("unused"),
            delete: () => Effect.die("unused"),
          },
          { discard: () => Effect.die("unused") },
          {
            type,
            commandId: CommandId.make(`hidden-${type}`),
            projectId: hidden,
            title: "Mine",
            workspaceRoot: "/bots/companion",
            force: true,
          } as ProjectMutation,
        ).pipe(Effect.flip);

        expect(refused).toMatchObject({ _tag: "ProjectInvalidError", projectId: hidden });
      }),
  );
});
