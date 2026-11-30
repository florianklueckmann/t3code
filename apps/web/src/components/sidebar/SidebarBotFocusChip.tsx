import { resolveBotAppearance } from "@t3tools/client-runtime/bot-appearance";
import type { BotFocus } from "@t3tools/client-runtime/bots";
import { useGT } from "gt-react";
import { XIcon } from "lucide-react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useUiStateStore } from "../../uiStateStore";
import { BotAvatar } from "../BotAvatar";
import { Button } from "../ui/button";

/** Shows which Bot's open threads lead the sidebar, and clears that focus. */
export function SidebarBotFocusChip() {
  const focus = useUiStateStore((state) => state.sidebarBotFocus);
  return focus === null ? null : <BotFocusChip focus={focus} />;
}

function BotFocusChip({ focus }: { readonly focus: BotFocus }) {
  const gt = useGT();
  const setBotFocus = useUiStateStore((state) => state.setSidebarBotFocus);
  const botsQuery = useEnvironmentQuery(
    serverEnvironment.botsLive({ environmentId: focus.environmentId, input: {} }),
  );
  const bot = botsQuery.data?.bots.find((candidate) => candidate.id === focus.botId) ?? null;
  const name = bot?.name ?? gt`Bot`;
  return (
    <div className="mt-1 flex h-7 w-fit max-w-full items-center gap-1.5 rounded-full border border-sidebar-border bg-sidebar-row-hover ps-1.5 pe-0.5 text-xs text-sidebar-foreground">
      {bot === null ? null : (
        <BotAvatar appearance={resolveBotAppearance(bot)} size={16} className="shrink-0" />
      )}
      <span className="min-w-0 truncate">{gt`Focus: ${{ bot: name }}`}</span>
      <Button
        type="button"
        size="icon-micro"
        variant="ghost-muted"
        className="shrink-0"
        aria-label={gt`Stop focusing on ${{ bot: name }}`}
        onClick={() => setBotFocus(null)}
      >
        <XIcon className="size-3" />
      </Button>
    </div>
  );
}
