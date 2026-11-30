import { TELEMETRY_ENABLED_BY_DEFAULT } from "@t3tools/shared/telemetryDefault";

// Start off until the saved connection-traces preference loads.
let sending = false;
let changedSinceLoad = false;

export const connectionTracesPreference = (preferences: {
  readonly connectionTracesEnabled?: boolean | undefined;
}): boolean => preferences.connectionTracesEnabled ?? TELEMETRY_ENABLED_BY_DEFAULT;

export const connectionTracesEnabled = () => sending;
export function setConnectionTracesEnabled(enabled: boolean): void {
  changedSinceLoad = true;
  sending = enabled;
}

// Imported lazily so the persistence graph never runs ahead of the imports `index.ts` orders first.
void import("../../persistence/imperative")
  .then(({ loadPreferences }) => loadPreferences())
  .then((preferences) => {
    if (!changedSinceLoad) sending = connectionTracesPreference(preferences);
  })
  .catch((error: unknown) => {
    console.warn("[tracing] could not read the connection traces setting", error);
  });
