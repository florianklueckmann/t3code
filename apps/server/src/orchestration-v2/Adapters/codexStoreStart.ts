import { ProviderDriverKind, type OrchestrationV2ProviderSession } from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";

import { codexStoreStartPermit } from "../../provider/Drivers/CodexHomeLayout.ts";

/**
 * Takes the start permit of the Codex store a process starts on, held by the returned child of
 * `scope`. Close it once the process has initialized; a live idle session holds no permit.
 */
export const takeCodexStoreStartPermit = Effect.fnUntraced(function* (input: {
  readonly storeHomePath: string;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly scope: Scope.Scope;
  readonly providerSessionId: OrchestrationV2ProviderSession["id"];
}) {
  const startPermit = yield* codexStoreStartPermit(input.storeHomePath).pipe(
    Effect.provideService(FileSystem.FileSystem, input.fileSystem),
    Effect.provideService(Path.Path, input.path),
    Effect.mapError(
      (cause) =>
        new ProviderAdapter.ProviderAdapterOpenSessionError({
          driver: ProviderDriverKind.make("codex"),
          providerSessionId: input.providerSessionId,
          cause,
        }),
    ),
  );
  const startScope = yield* Scope.fork(input.scope);
  yield* startPermit.takeScoped(1).pipe(Scope.provide(startScope));
  return startScope;
});
