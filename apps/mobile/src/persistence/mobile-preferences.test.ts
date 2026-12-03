import { describe, expect, it } from "@effect/vitest";
import { BotId, EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { vi } from "vite-plus/test";

vi.mock("expo-secure-store", () => ({}));
vi.mock("expo-sqlite", () => ({}));

import * as MobileDatabase from "./mobile-database";
import * as MobilePreferences from "./mobile-preferences";
import * as MobileSecureStorage from "./mobile-secure-storage";

function storeLayer() {
  let stored = Option.none<MobileDatabase.StoredPreferencesJson>();
  const database = {
    loadPreferencesJson: Effect.sync(() => stored),
    savePreferencesJson: (payload: string, updatedAt: number) =>
      Effect.sync(() => {
        stored = Option.some({ payload, updatedAt });
      }),
  } as unknown as MobileDatabase.MobileDatabase["Service"];
  const secureStorage = MobileSecureStorage.MobileSecureStorage.of({
    getItem: () => Effect.succeed(null),
    setItem: () => Effect.void,
    removeItem: () => Effect.void,
  });
  return MobilePreferences.layer.pipe(
    Layer.provide(Layer.succeed(MobileDatabase.MobileDatabase, database)),
    Layer.provide(Layer.succeed(MobileSecureStorage.MobileSecureStorage, secureStorage)),
  );
}

describe("mobile preferences store", () => {
  it.effect("keeps a cleared Bot focus cleared after a reload", () =>
    Effect.gen(function* () {
      const store = yield* MobilePreferences.MobilePreferencesStore;
      const focus = { environmentId: EnvironmentId.make("env-1"), botId: BotId.make("bot-1") };
      yield* store.savePatch({ threadListBotFocus: focus });
      expect((yield* store.load).threadListBotFocus).toEqual(focus);

      yield* store.savePatch({ threadListBotFocus: null });
      yield* store.savePatch({ workingShelfEnabled: false });

      expect((yield* store.load).threadListBotFocus).toBeNull();
    }).pipe(Effect.provide(storeLayer())),
  );
});
