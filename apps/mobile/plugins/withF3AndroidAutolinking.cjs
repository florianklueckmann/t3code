const { withSettingsGradle } = require("expo/config-plugins");

const autolinkModules = "expoAutolinking.useExpoModules()";
// Expo's native module registry initializes Observe before JS can check for an EAS project.
const excludeObserve = "expoAutolinking.exclude = ['expo-observe']";

module.exports = function withF3AndroidAutolinking(config) {
  return withSettingsGradle(config, (nextConfig) => {
    const settings = nextConfig.modResults;
    if (settings.contents.includes(excludeObserve)) return nextConfig;
    if (settings.language !== "groovy" || !settings.contents.includes(autolinkModules)) {
      throw new Error("Could not exclude Expo Observe from the F3 Android build.");
    }
    settings.contents = settings.contents.replace(
      autolinkModules,
      `${excludeObserve}\n${autolinkModules}`,
    );
    return nextConfig;
  });
};
