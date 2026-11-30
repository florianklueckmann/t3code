import { useGT } from "gt-react-native";
import { View } from "react-native";

import { Chip } from "../../components/ui/Chip";
import { cn } from "../../lib/cn";
import { useConnectedBots } from "./bots-across-environments";
import { useThreadListBotFocus } from "./useThreadListBotFocus";

/** Under the Bot rail: which Bot's open threads lead the list. Tapping it clears that focus. */
export function BotFocusChip(props: { readonly pane: "screen" | "sidebar" }) {
  const gt = useGT();
  const { focus, setFocus } = useThreadListBotFocus();
  const bots = useConnectedBots();
  if (focus === null) return null;
  const bot = bots.find(
    (entry) => entry.environmentId === focus.environmentId && entry.bot.id === focus.botId,
  )?.bot;
  const name = bot?.name ?? gt`Bot`;
  return (
    <View className={cn("flex-row pb-2", props.pane === "sidebar" ? "px-1" : "px-3")}>
      <Chip
        label={gt`Focus: ${{ bot: name }}`}
        trailingIcon="xmark"
        size="small"
        accessibilityLabel={gt`Stop focusing on ${{ bot: name }}`}
        onPress={() => setFocus(null)}
      />
    </View>
  );
}
