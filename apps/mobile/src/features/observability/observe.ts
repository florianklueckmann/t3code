import Constants from "expo-constants";
import type { ObserveModule } from "expo-observe";
import { TELEMETRY_ENABLED_BY_DEFAULT } from "@t3tools/shared/telemetryDefault";

// Importing expo-observe installs its global JS error handler; reports leave only through the relay.
const relayUrl: unknown = Constants.expoConfig?.extra?.relay?.url;
const appVariant: unknown = Constants.expoConfig?.extra?.appVariant;
const projectId: unknown = Constants.expoConfig?.extra?.eas?.projectId;
// On Android, importing expo-observe initializes a native manager that requires a project ID.
const observer =
  typeof projectId === "string" && projectId.trim() !== ""
    ? import("expo-observe").then(({ Observe }) => Observe)
    : null;

export const crashReportingAvailable =
  observer !== null && typeof relayUrl === "string" && relayUrl.trim() !== "";

interface PromiseRejectionTracker {
  readonly enablePromiseRejectionTracker?: (options: {
    readonly allRejections: boolean;
    readonly onUnhandled: (id: number, rejection: unknown) => void;
  }) => void;
}

// React Native tracks unhandled rejections only in development, for LogBox; Observe has no hook.
let latestConfiguration = 0;

const configure = (observe: ObserveModule, dispatchingEnabled: boolean) =>
  observe.configure({
    dispatchingEnabled,
    ...(typeof appVariant === "string" ? { environment: appVariant } : {}),
  });

// While sending is off, a dispatch pass drops what it finds, so one runs before turning it back on.
// Best effort: Observe skips the pass while it is backing off from a failed send.
export async function setCrashReportsEnabled(enabled: boolean) {
  const configuration = ++latestConfiguration;
  const observe = await observer;
  if (!observe || configuration !== latestConfiguration) return;
  const dispatchingEnabled = crashReportingAvailable && enabled;
  if (dispatchingEnabled) {
    await observe.dispatchEvents();
    if (configuration !== latestConfiguration) return;
  }
  configure(observe, dispatchingEnabled);
}

export function reportRenderError(error: unknown) {
  void observer?.then((observe) => observe.reportError(error)).catch(() => undefined);
}

async function initializeCrashReporting() {
  const observe = await observer;
  if (!observe) return;
  if (!__DEV__) {
    const hermes: PromiseRejectionTracker | undefined = Reflect.get(globalThis, "HermesInternal");
    hermes?.enablePromiseRejectionTracker?.({
      allRejections: true,
      onUnhandled: (_id, rejection) => observe.reportError(rejection),
    });
  }
  if (latestConfiguration !== 0) return;
  if (!crashReportingAvailable) {
    configure(observe, false);
    return;
  }
  // Observe keeps its last configuration across launches and sends while it has none, so with an
  // off default it stays off until the setting loads. Only a dispatch pass drops pending events,
  // and applying the loaded setting without one keeps the last session's native crash. Imported
  // lazily so the persistence graph never runs ahead of the imports `index.ts` orders first.
  if (!TELEMETRY_ENABLED_BY_DEFAULT) configure(observe, false);
  const { loadPreferences } = await import("../../persistence/imperative");
  const preferences = await loadPreferences();
  if (latestConfiguration !== 0) return;
  const enabled = preferences.crashReportsEnabled ?? TELEMETRY_ENABLED_BY_DEFAULT;
  if (TELEMETRY_ENABLED_BY_DEFAULT) await setCrashReportsEnabled(enabled);
  else configure(observe, enabled);
}

void initializeCrashReporting().catch((error: unknown) =>
  console.warn("[observe] could not initialize crash reporting", error),
);
