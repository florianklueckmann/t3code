import {
  BOT_ACCESSORY_OPTIONS,
  BOT_COLOR_OPTIONS,
  BOT_COLOR_PALETTE,
  BOT_EYES_OPTIONS,
  BOT_FACE_OPTIONS,
  BOT_MOUTH_OPTIONS,
  BOT_SHAPE_OPTIONS,
  BOT_TOPPER_OPTIONS,
  completeBotAppearance,
  defaultBotAppearance,
  randomBotAppearance,
  type BotMood,
} from "@t3tools/client-runtime/bot-appearance";
import type { BotAppearance } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BotAvatar } from "../../components/BotAvatar";
import { Button } from "../../components/ui/Button";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useBotEditor } from "./bot-editor";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

const MOOD_PREVIEWS: ReadonlyArray<{ readonly mood: BotMood; readonly label: string }> = [
  { mood: "idle", label: "Idle" },
  { mood: "working", label: "Working" },
  { mood: "attention", label: "Needs you" },
  { mood: "done", label: "Done" },
  { mood: "failed", label: "Failed" },
];

/** A look this server can keep: servers without parts would silently drop them. */
function storable(appearance: BotAppearance, partsSupported: boolean): BotAppearance {
  return completeBotAppearance(
    partsSupported
      ? appearance
      : { color: appearance.color, face: appearance.face, topper: appearance.topper },
  );
}

function withEyes(appearance: BotAppearance, eyes: BotAppearance["eyes"]): BotAppearance {
  const { eyes: _replaced, ...rest } = appearance;
  return eyes === undefined ? rest : { ...rest, eyes };
}

function withMouth(appearance: BotAppearance, mouth: BotAppearance["mouth"]): BotAppearance {
  const { mouth: _replaced, ...rest } = appearance;
  return mouth === undefined ? rest : { ...rest, mouth };
}

/** Edits the look in the open Bot draft; the Bot form's save keeps it. */
export function BotLookRouteScreen() {
  const { draft, setDraft, environmentId } = useBotEditor();
  const config = useEnvironmentServerConfig(environmentId);
  const partsSupported = config?.environment.capabilities.botAppearanceParts === true;
  const insets = useSafeAreaInsets();

  if (!draft) {
    return (
      <SettingsScreen title="Look">
        <Text className="p-5 text-base text-foreground-muted">Open a Bot form first.</Text>
      </SettingsScreen>
    );
  }

  const shown = draft.appearance ?? defaultBotAppearance(draft.botId);
  const set = (next: BotAppearance) =>
    setDraft((current) => ({ ...current, appearance: storable(next, partsSupported) }));
  const preview = (patch: Partial<BotAppearance>) => storable({ ...shown, ...patch }, true);

  return (
    <SettingsScreen title="Look">
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <View className="items-center gap-1 py-2">
          <BotAvatar appearance={shown} size={88} />
          {draft.name.trim() ? (
            <Text className="text-sm text-foreground-muted" numberOfLines={1}>
              {draft.name.trim()}
            </Text>
          ) : null}
        </View>
        <SettingsSection title="Preview at 24 px">
          <View className="flex-row items-end justify-between px-4 py-3">
            {MOOD_PREVIEWS.map(({ mood, label }) => (
              <View
                key={mood}
                className="items-center gap-1"
                accessible
                accessibilityLabel={`${label} preview`}
              >
                <BotAvatar appearance={shown} size={24} mood={mood} />
                <Text className="text-xs text-foreground-muted">{label}</Text>
              </View>
            ))}
            <View className="items-center gap-1" accessible accessibilityLabel="14 px preview">
              <BotAvatar appearance={shown} size={14} />
              <Text className="text-xs text-foreground-muted">14 px</Text>
            </View>
          </View>
        </SettingsSection>
        <SettingsSection title="Color">
          {/* Two even rows of four; eight in one row do not fit a phone. */}
          <View className="flex-row flex-wrap gap-y-2 p-3">
            {BOT_COLOR_OPTIONS.map((option) => (
              <View key={option.value} className="w-1/4 items-center">
                <OptionButton
                  label={option.label}
                  checked={shown.color === option.value}
                  round
                  onPress={() => set({ ...shown, color: option.value })}
                >
                  <View
                    className="size-7 rounded-full border border-black/10"
                    style={{ backgroundColor: BOT_COLOR_PALETTE[option.value].body }}
                  />
                </OptionButton>
              </View>
            ))}
          </View>
        </SettingsSection>
        {partsSupported ? (
          <SettingsSection title="Shape">
            <OptionRow>
              {BOT_SHAPE_OPTIONS.map((option) => (
                <OptionButton
                  key={option.value}
                  label={option.label}
                  checked={(shown.shape ?? "rounded") === option.value}
                  onPress={() => set({ ...shown, shape: option.value })}
                >
                  <BotAvatar
                    appearance={preview({ shape: option.value, topper: "none" })}
                    size={32}
                  />
                </OptionButton>
              ))}
            </OptionRow>
          </SettingsSection>
        ) : null}
        <SettingsSection title="Face">
          <OptionRow>
            {BOT_FACE_OPTIONS.map((option) => (
              <OptionButton
                key={option.value}
                label={option.label}
                checked={shown.face === option.value}
                // A new face brings its own eyes and mouth.
                onPress={() => {
                  const { eyes: _eyes, mouth: _mouth, ...rest } = shown;
                  set({ ...rest, face: option.value });
                }}
              >
                <BotAvatar
                  appearance={{
                    color: shown.color,
                    face: option.value,
                    topper: "none",
                    shape: shown.shape ?? "rounded",
                  }}
                  size={32}
                />
              </OptionButton>
            ))}
          </OptionRow>
        </SettingsSection>
        {partsSupported ? (
          <>
            <SettingsSection title="Eyes">
              <OptionRow>
                {[{ value: undefined, label: "Match face" }, ...BOT_EYES_OPTIONS].map((option) => (
                  <OptionButton
                    key={option.value ?? "face"}
                    label={option.label}
                    checked={shown.eyes === option.value}
                    onPress={() => set(withEyes(shown, option.value))}
                  >
                    <BotAvatar
                      appearance={withEyes(preview({ topper: "none" }), option.value)}
                      size={32}
                    />
                  </OptionButton>
                ))}
              </OptionRow>
            </SettingsSection>
            <SettingsSection title="Mouth">
              <OptionRow>
                {[{ value: undefined, label: "Match face" }, ...BOT_MOUTH_OPTIONS].map((option) => (
                  <OptionButton
                    key={option.value ?? "face"}
                    label={option.label}
                    checked={shown.mouth === option.value}
                    onPress={() => set(withMouth(shown, option.value))}
                  >
                    <BotAvatar
                      appearance={withMouth(preview({ topper: "none" }), option.value)}
                      size={32}
                    />
                  </OptionButton>
                ))}
              </OptionRow>
            </SettingsSection>
          </>
        ) : null}
        <SettingsSection title="Topper">
          <OptionRow>
            {BOT_TOPPER_OPTIONS.map((option) => (
              <OptionButton
                key={option.value}
                label={option.label}
                checked={shown.topper === option.value}
                onPress={() => set({ ...shown, topper: option.value })}
              >
                <BotAvatar appearance={{ ...shown, topper: option.value }} size={32} />
              </OptionButton>
            ))}
          </OptionRow>
        </SettingsSection>
        {partsSupported ? (
          <SettingsSection title="Accessory">
            <OptionRow>
              {BOT_ACCESSORY_OPTIONS.map((option) => (
                <OptionButton
                  key={option.value}
                  label={option.label}
                  checked={(shown.accessory ?? "none") === option.value}
                  onPress={() => set({ ...shown, accessory: option.value })}
                >
                  <BotAvatar appearance={preview({ accessory: option.value })} size={32} />
                </OptionButton>
              ))}
            </OptionRow>
          </SettingsSection>
        ) : null}
        <View className="gap-3">
          <Button
            tone="secondary"
            fullWidth
            onPress={() => set(randomBotAppearance())}
            label="Randomize"
          />
          <Button
            tone="secondary"
            fullWidth
            disabled={draft.appearance === null}
            onPress={() => setDraft((current) => ({ ...current, appearance: null }))}
            label="Reset to default"
          />
        </View>
      </ScrollView>
    </SettingsScreen>
  );
}

function OptionRow(props: { readonly children: ReactNode }) {
  return <View className="flex-row flex-wrap gap-2 p-3">{props.children}</View>;
}

function OptionButton(props: {
  readonly label: string;
  readonly checked: boolean;
  readonly round?: boolean;
  readonly onPress: () => void;
  readonly children: ReactNode;
}) {
  const shape = props.round ? "rounded-full" : "rounded-xl";
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={props.label}
      accessibilityState={{ checked: props.checked }}
      onPress={props.onPress}
      className={`size-12 items-center justify-center border-2 active:opacity-70 ${shape} ${
        props.checked ? "border-foreground" : "border-transparent"
      }`}
    >
      {props.children}
    </Pressable>
  );
}
