import { useAtomValue } from "@effect/atom-react";
import type { BotFocus } from "@t3tools/client-runtime/bots";
import { AsyncResult } from "effect/reactivity";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

/** The Bot whose open threads lead the thread list, and its setter; null clears it. */
export function useThreadListBotFocus() {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const focus = AsyncResult.isSuccess(preferences)
    ? (preferences.value.threadListBotFocus ?? null)
    : null;
  const setFocus = (next: BotFocus | null) => {
    void savePreferences({ threadListBotFocus: next });
  };
  return { focus, setFocus } as const;
}
