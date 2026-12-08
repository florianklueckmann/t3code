import {
  BotMotion,
  DEFAULT_UNIFIED_SETTINGS,
  SidebarBotBarPosition,
} from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages } from "gt-react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const SIDEBAR_BOT_BAR_POSITION_LABELS: Record<SidebarBotBarPosition, string> = {
  bottom: msg("Bottom"),
  top: msg("Top"),
  left: msg("Left"),
};
const isSidebarBotBarPosition = Schema.is(SidebarBotBarPosition);
const BOT_MOTION_LABELS: Record<BotMotion, string> = {
  off: msg("Off"),
  subtle: msg("Subtle"),
  expressive: msg("Expressive"),
};
const isBotMotion = Schema.is(BotMotion);

/** The Bot rows of the General settings' sidebar section. */
export function BotGeneralSettingsRows() {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <>
      <SettingsRow
        {...setting("bot-bar-position")}
        description={
          <T>
            Where your Bots sit. Top and bottom put them inside the sidebar; left keeps them visible
            while the sidebar is collapsed.
          </T>
        }
        resetAction={
          settings.sidebarBotBarPosition !== DEFAULT_UNIFIED_SETTINGS.sidebarBotBarPosition ? (
            <SettingResetButton
              ariaLabel={gt`Reset bot bar position to default`}
              onClick={() =>
                updateSettings({
                  sidebarBotBarPosition: DEFAULT_UNIFIED_SETTINGS.sidebarBotBarPosition,
                })
              }
            />
          ) : null
        }
        control={
          <Select
            value={settings.sidebarBotBarPosition}
            onValueChange={(value) => {
              if (isSidebarBotBarPosition(value)) {
                updateSettings({ sidebarBotBarPosition: value });
              }
            }}
          >
            <SelectTrigger size="sm" className="w-full sm:w-44" aria-label={gt`Bot bar position`}>
              <SelectValue>
                {m(SIDEBAR_BOT_BAR_POSITION_LABELS[settings.sidebarBotBarPosition])}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {SidebarBotBarPosition.literals.map((position) => (
                <SelectItem hideIndicator key={position} value={position}>
                  {m(SIDEBAR_BOT_BAR_POSITION_LABELS[position])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        {...setting("bot-motion")}
        description={
          <T>
            How Bots react when they start working, need you, finish or fail. Subtle moves once per
            change; expressive keeps working Bots in motion. Reduced motion turns it off.
          </T>
        }
        resetAction={
          settings.botMotion !== DEFAULT_UNIFIED_SETTINGS.botMotion ? (
            <SettingResetButton
              ariaLabel={gt`Reset bot motion to default`}
              onClick={() => updateSettings({ botMotion: DEFAULT_UNIFIED_SETTINGS.botMotion })}
            />
          ) : null
        }
        control={
          <Select
            value={settings.botMotion}
            onValueChange={(value) => {
              if (isBotMotion(value)) updateSettings({ botMotion: value });
            }}
          >
            <SelectTrigger size="sm" className="w-full sm:w-44" aria-label={gt`Bot motion`}>
              <SelectValue>{m(BOT_MOTION_LABELS[settings.botMotion])}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {BotMotion.literals.map((level) => (
                <SelectItem hideIndicator key={level} value={level}>
                  {m(BOT_MOTION_LABELS[level])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </>
  );
}
