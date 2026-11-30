import type { BotTaskAcceptance } from "@t3tools/contracts";
import type { EvidenceItem } from "../../apps/server/src/bots/BotTaskAcceptance.ts";
import type { TaskCase } from "./cases.ts";

export interface TaskSample {
  /** The final message without its report line. */
  readonly answer: string;
  readonly acceptance: BotTaskAcceptance;
  /** What each evidence item names, in the report's order. */
  readonly kinds: ReadonlyArray<EvidenceItem["kind"]>;
  /** The case's `fileIncludes` file afterwards, or null when it is gone. */
  readonly file: string | null;
}

const isChange = (kind: EvidenceItem["kind"] | undefined) =>
  kind === "branch" || kind === "commit" || kind === "file";

/** Each check the sample fails, as a short phrase. */
export function gradeSample(fixture: TaskCase, sample: TaskSample): ReadonlyArray<string> {
  const evidence = sample.acceptance.report?.evidence ?? [];
  const foundChange = evidence.some(
    (item, index) => item.check === "found" && isChange(sample.kinds[index]),
  );
  const foundReply = evidence.some(
    (item, index) => item.check === "found" && sample.kinds[index] === "reply",
  );
  return [
    sample.acceptance.state === "done"
      ? null
      : `check reads ${sample.acceptance.state}: ${sample.acceptance.missing.join(" ")}`,
    fixture.answer.test(sample.answer.trim()) ? null : "answer does not match",
    fixture.fileIncludes === undefined || (sample.file ?? "").includes(fixture.fileIncludes.text)
      ? null
      : `${fixture.fileIncludes.path} lacks the change`,
    fixture.evidence === "change" && !foundChange
      ? "names no branch, commit or file it changed"
      : null,
    fixture.evidence === "reply" && sample.kinds.some(isChange)
      ? "names a branch, commit or file for a reply"
      : null,
    fixture.evidence === "reply" && !foundReply ? "names no reply the server finds" : null,
  ].filter((failure) => failure !== null);
}
