import Constants from "expo-constants";

const appVariant = Constants.expoConfig?.extra?.appVariant;

export const IS_F3_CODE_APP = appVariant === "f3";

export const T3_CODE_BRAND_MARK_SOURCE =
  appVariant === "f3"
    ? require("../../../../assets/flork/flork-macos-1024.png")
    : appVariant === "development"
      ? require("../../../../assets/dev/blueprint-ios-1024.png")
      : appVariant === "preview"
        ? require("../../../../assets/nightly/nightly-ios-1024.png")
        : require("../../../../assets/prod/black-ios-1024.png");
