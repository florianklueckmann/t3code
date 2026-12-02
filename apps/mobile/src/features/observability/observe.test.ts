import { afterEach, expect, it, vi } from "vite-plus/test";

const { configure, dispatchEvents, loadPreferences, expo } = vi.hoisted(() => ({
  configure: vi.fn(),
  dispatchEvents: vi.fn(async () => undefined),
  loadPreferences: vi.fn(),
  expo: { projectId: "test-project" as string | undefined },
}));

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: { extra: { eas: expo, relay: { url: "https://relay.example.test" } } },
  },
}));
vi.mock("expo-observe", () => ({
  Observe: { configure, dispatchEvents, reportError: () => undefined },
}));
vi.mock("../../persistence/imperative", () => ({ loadPreferences }));

afterEach(() => {
  expo.projectId = "test-project";
  vi.unstubAllGlobals();
});

it.each([
  { setting: "unset", preferences: {}, sends: false },
  { setting: "on", preferences: { crashReportsEnabled: true }, sends: true },
  { setting: "off", preferences: { crashReportsEnabled: false }, sends: false },
])("sends crash reports only when the setting is on: $setting", async ({ preferences, sends }) => {
  vi.resetModules();
  configure.mockClear();
  dispatchEvents.mockClear();
  vi.stubGlobal("__DEV__", true);
  loadPreferences.mockResolvedValue(preferences);

  await import("./observe");

  await vi.waitFor(() => expect(configure).toHaveBeenCalledTimes(2));
  // Off before the setting loads, so a fresh install or an upgrade sends nothing in between.
  expect(configure.mock.calls[0]?.[0]).toMatchObject({ dispatchingEnabled: false });
  expect(configure).toHaveBeenLastCalledWith(
    expect.objectContaining({ dispatchingEnabled: sends }),
  );
  // A dispatch pass while sending is off would drop the last session's crash.
  expect(dispatchEvents).not.toHaveBeenCalled();
});

it("keeps crash reporting off without an Expo project", async () => {
  vi.resetModules();
  configure.mockClear();
  dispatchEvents.mockClear();
  expo.projectId = undefined;

  const { crashReportingAvailable, setCrashReportsEnabled } = await import("./observe");
  await setCrashReportsEnabled(true);

  expect(crashReportingAvailable).toBe(false);
  expect(configure).not.toHaveBeenCalled();
  expect(dispatchEvents).not.toHaveBeenCalled();
});
