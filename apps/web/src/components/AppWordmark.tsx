import type { SVGProps } from "react";

import { IS_F3_CODE } from "~/branding";
import { F3Wordmark } from "./F3Wordmark";
import { T3Wordmark } from "./T3Wordmark";

/** The build's wordmark: "F3" in F3 Code builds, "T3" otherwise. */
export function AppWordmark(props: SVGProps<SVGSVGElement>) {
  return IS_F3_CODE ? <F3Wordmark {...props} /> : <T3Wordmark {...props} />;
}
