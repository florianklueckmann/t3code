import Constants from "expo-constants";

const appVariant = Constants.expoConfig?.extra?.appVariant;

export const IS_F3_CODE_APP = appVariant === "f3";

export const T3_CODE_BRAND_MARK_SOURCE =
  appVariant === "f3"
    ? require("../../../../assets/flork/flork-macos-1024.png")
    : appVariant === "development"
      ? require("../../../../assets/dev/blueprint-web-apple-touch-180.png")
      : appVariant === "preview"
        ? require("../../../../assets/nightly/nightly-web-apple-touch-180.png")
        : require("../../../../assets/prod/t3-black-web-apple-touch-180.png");
