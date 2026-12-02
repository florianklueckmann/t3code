import { sign as signApplication, type SignOptions } from "@electron/osx-sign";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

export default async function sign(options: SignOptions): Promise<void> {
  // electron-builder does not resolve Apple Development identities for non-App-Store targets.
  const localIdentity = await Effect.runPromise(
    Config.option(Config.String("F3CODE_MAC_SIGNING_IDENTITY")),
  );
  await signApplication({
    ...options,
    ...(Option.isSome(localIdentity) ? { identity: localIdentity.value } : {}),
    batchCodesignCalls: true,
  });
}
