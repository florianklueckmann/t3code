import { createMemoryHistory } from "@tanstack/react-router";
import {
  BotId,
  botHomeProjectId,
  type BotSummary,
  ProviderInstanceId,
  WS_METHODS,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const BOT: BotSummary = {
  id: BotId.make("bartin"),
  name: "Bartin",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  learningPolicy: "after_adoption",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
  pendingLearning: 0,
  projects: [],
};

it("shows the Bot on the rows of conversations started with it", async () => {
  await page.viewport(1400, 900);
  const inProject = { ...threadWithHistory("project-conversation", 1), botId: BOT.id };
  const noProject = {
    ...threadWithHistory("own-home-conversation", 1),
    botId: BOT.id,
    projectId: botHomeProjectId(BOT.id),
  };
  using _environment = installFakeEnvironment([inProject, noProject]);
  using _bots = answerRpc(WS_METHODS.botsSubscribe, () =>
    Stream.concat(Stream.make({ bots: [BOT] }), Stream.never),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  const row = (title: string) => page.getByTestId("sidebar-row-card").filter({ hasText: title });
  await expect
    .element(row(inProject.title).getByText("Bartin · render", { exact: true }))
    .toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /^Thread project-conversation, .*Bartin · render$/ }))
    .toBeInTheDocument();
  // A conversation in the Bot's own Home has no project to name.
  await expect.element(row(noProject.title).getByText("Bartin", { exact: true })).toBeVisible();
});
