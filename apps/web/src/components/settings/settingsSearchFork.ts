import { msg } from "gt-react";

import type { SettingsSearchItem } from "./settingsSearch";

/** The Bot rows of General settings, listed after the Working section. */
export const BOT_GENERAL_SETTINGS_SEARCH_ITEMS = [
  {
    id: "bot-bar-position",
    title: msg("Bot bar position"),
    to: "/settings/general",
    searchTerms: [msg("bots rail capsule sidebar top bottom left placement")],
  },
  {
    id: "bot-motion",
    title: msg("Bot motion"),
    to: "/settings/general",
    searchTerms: [msg("bots animation mood status expressive subtle reduced motion")],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;

/** The Bots and MCP connections pages, listed after secret providers. */
export const BOT_SETTINGS_SEARCH_ITEMS = [
  {
    id: "bots",
    title: msg("Bots"),
    to: "/settings/bots",
    searchTerms: [
      msg(
        "assistant agent instructions project conversation preferred sources learning own home distribute tasks",
      ),
    ],
  },
  {
    id: "mcp-connections",
    title: msg("MCP connections"),
    to: "/settings/mcp-connections",
    searchTerms: [msg("mcp server tool account credentials header token stdio http bindings")],
  },
  {
    id: "mcp-connections-add",
    title: msg("Add MCP connection"),
    to: "/settings/mcp-connections",
    targetId: "mcp-connections",
    searchTerms: [msg("new mcp server tool account")],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
