import { useAtomValue } from "@effect/atom-react";
import type { BotMotion } from "@t3tools/contracts/settings";
import { AsyncResult } from "effect/reactivity";

import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";

const BOT_MOTION_OPTIONS: ReadonlyArray<{
  readonly value: BotMotion;
  readonly label: string;
  readonly description: string;
}> = [
  { value: "off", label: "Off", description: "Bots only change their face." },
  { value: "subtle", label: "Subtle", description: "One short move when a Bot's state changes." },
  {
    value: "expressive",
    label: "Expressive",
    description: "Working Bots also keep moving while the list is on screen.",
  },
];

/** How Bots in the rail react to their state on this device. */
export function BotMotionSection() {
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const selected = AsyncResult.isSuccess(preferences)
    ? (preferences.value.botMotion ?? "subtle")
    : null;
  return (
    <SettingsSection
      title="Bot motion"
      footer="Reduced motion in system settings turns it off on this device."
    >
      {BOT_MOTION_OPTIONS.map((option, index) => (
        <ListChoiceRow
          key={option.value}
          label={option.label}
          description={option.description}
          selected={selected === option.value}
          separated={index > 0}
          disabled={selected === null}
          onPress={() => {
            void savePreferences({ botMotion: option.value });
          }}
        />
      ))}
    </SettingsSection>
  );
}
