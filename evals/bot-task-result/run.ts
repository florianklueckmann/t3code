// @effect-diagnostics nodeBuiltinImport:off - standalone eval CLI and fixture files.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { BotId, type Project, ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ServerConfig from "../../apps/server/src/config.ts";
import * as Acceptance from "../../apps/server/src/bots/BotTaskAcceptance.ts";
import { buildBotInstructions } from "../../apps/server/src/bots/BotTurnContext.ts";
import * as ProjectService from "../../apps/server/src/project/ProjectService.ts";
import * as GitVcsDriver from "../../apps/server/src/vcs/GitVcsDriver.ts";
import * as VcsProcess from "../../apps/server/src/vcs/VcsProcess.ts";
import { CASES, SEED_FILES, type TaskCase } from "./cases.ts";
import { gradeSample } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    "codex-home": { type: "string" },
    model: { type: "string", default: "gpt-6-luna" },
    effort: { type: "string", default: "medium" },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "3" },
  },
});
const samples = Number(values.samples);
const fixtures = CASES.filter((fixture) => !values.case || values.case.includes(fixture.id));
const codexHome = values["codex-home"] ? NodePath.resolve(values["codex-home"]) : null;
if (!values.out || !codexHome || !fixtures.length || !Number.isSafeInteger(samples) || samples < 1)
  throw new Error(
    "Use --out <dir> --codex-home <dir> [--model <id>] [--effort <level>] [--case <id>] [--samples <n>].",
  );
if (codexHome === NodePath.join(NodeOS.homedir(), ".codex"))
  throw new Error("Point --codex-home at a test home, not your own Codex home.");
const out = NodePath.resolve(values.out);
NodeFS.mkdirSync(out, { recursive: true });

const run = NodeUtil.promisify(NodeChildProcess.execFile);
const git = (cwd: string, ...args: ReadonlyArray<string>) => run("git", args, { cwd });

const botId = BotId.make("bot-eval");
const projectId = ProjectId.make("project-eval");
/** A direct task's whole work-thread context, as the server builds it. */
const instructions = buildBotInstructions({
  botId,
  botName: "Acme Helper",
  botInstructions: "",
  projectId,
  projectTitle: "acme/app",
  guidance: "",
  sources: [],
  task: {
    taskId: "task-eval",
    botId,
    projectId,
    origin: "direct",
    homeThreadId: "thread-home",
    dueAt: null,
    sessionAt: null,
    allowChanges: true,
    watch: null,
  },
  learningPolicy: "after_adoption",
  continuation: "",
  activeLearning: { lines: [], omitted: 0, summary: { selected: [], eligible: 0, chars: 0 } },
  ownHome: false,
  conversation: false,
}).instructions;

const seed = async (dir: string) => {
  for (const [file, text] of Object.entries(SEED_FILES)) {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(dir, file)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(dir, file), text);
  }
  await git(dir, "init", "-b", "main");
  await git(dir, "-c", "user.name=Eval", "-c", "user.email=eval@example.com", "add", "-A");
  await git(
    dir,
    "-c",
    "user.name=Eval",
    "-c",
    "user.email=eval@example.com",
    "commit",
    "-m",
    "Seed",
  );
};

/** One work-thread turn through `codex exec`; returns its final message. */
const turn = async (dir: string, brief: string) => {
  const last = `${dir}.last.md`;
  const exec = run(
    "codex",
    [
      "exec",
      "--ephemeral",
      "--ignore-user-config",
      "--skip-git-repo-check",
      "-s",
      "workspace-write",
      "-m",
      values.model!,
      "-c",
      `model_reasoning_effort=${JSON.stringify(values.effort)}`,
      "-c",
      // A JSON string is a valid TOML basic string.
      `developer_instructions=${JSON.stringify(instructions)}`,
      "-C",
      dir,
      "-o",
      last,
      brief,
    ],
    { env: { ...process.env, CODEX_HOME: codexHome }, timeout: 600_000, maxBuffer: 64 << 20 },
  );
  // Codex reads a piped stdin as more prompt and waits for it to close.
  exec.child.stdin?.end();
  await exec;
  return NodeFS.readFileSync(last, "utf8");
};

const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const gitLayer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "bot-task-result-eval-" }).pipe(
      Layer.provide(platform),
    ),
  ),
  Layer.provideMerge(platform),
);
const evidenceLayer = (root: string) =>
  Acceptance.layer.pipe(
    Layer.provide(
      Layer.mock(ProjectService.ProjectService)({
        getById: () => Effect.succeedSome({ workspaceRoot: root } as Project),
      }),
    ),
    Layer.provide(gitLayer),
  );

/** The server's result check on a final message, with evidence checked in `dir`. */
const checkResult = Effect.fn("BotTaskResultEval.checkResult")(
  function* (dir: string, final: string) {
    const { report, text } = Acceptance.readResultReport(final);
    const items = report?.evidence.map(Acceptance.classifyEvidence) ?? [];
    const evidence = yield* Acceptance.BotTaskEvidence;
    const checks =
      report === null
        ? []
        : yield* evidence.check({ projectId, worktreePath: dir, reply: text, items });
    return {
      answer: text,
      acceptance: Acceptance.decideAcceptance(report, checks),
      kinds: items.map((item) => item.kind),
    };
  },
  (effect, dir) => effect.pipe(Effect.provide(evidenceLayer(dir)), Effect.scoped),
);

const rows: Array<Record<string, unknown>> = [];
const sampleOne = async (fixture: TaskCase, sample: number) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), `t3-task-result-${fixture.id}-`));
  await seed(dir);
  let final = "";
  let error: string | null = null;
  try {
    final = await turn(dir, fixture.brief);
  } catch (cause) {
    error = String(cause).slice(0, 2_000);
  }
  const checked = await Effect.runPromise(checkResult(dir, final));
  const filePath = fixture.fileIncludes && NodePath.join(dir, fixture.fileIncludes.path);
  const file =
    filePath && NodeFS.existsSync(filePath) ? NodeFS.readFileSync(filePath, "utf8") : null;
  const failures = error ? [`turn failed: ${error}`] : gradeSample(fixture, { ...checked, file });
  rows.push({
    id: fixture.id,
    sample,
    model: values.model,
    pass: failures.length === 0,
    failures,
    final,
  });
  process.stdout.write(
    `${fixture.id} #${sample}: ${failures.length === 0 ? "pass" : `fail (${failures.join("; ")})`}\n`,
  );
  NodeFS.rmSync(dir, { recursive: true, force: true });
  NodeFS.rmSync(`${dir}.last.md`, { force: true });
};

for (const fixture of fixtures)
  await Promise.all(Array.from({ length: samples }, (_, index) => sampleOne(fixture, index + 1)));

NodeFS.writeFileSync(
  NodePath.join(out, "results.jsonl"),
  rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
);
const summary = [
  `# Bot task result (${values.model}, ${values.effort})`,
  "",
  "| Case | Passed |",
  "| --- | --- |",
  ...fixtures.map((fixture) => {
    const sampled = rows.filter((row) => row.id === fixture.id);
    const passed = sampled.filter((row) => row.pass).length;
    return `| ${fixture.id} | ${passed}/${sampled.length} ${passed * 2 > sampled.length ? "pass" : "FAIL"} |`;
  }),
  "",
].join("\n");
NodeFS.writeFileSync(NodePath.join(out, "summary.md"), summary);
process.stdout.write(`\n${summary}`);
