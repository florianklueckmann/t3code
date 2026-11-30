import { describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, MessageId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { mFallback } from "gt-i18n";
import type { M } from "gt-i18n";
import remarkParse from "remark-parse";
import { unified } from "unified";

import {
  formatThreadLink,
  guessThreadLinkRef,
  hostedThreadLink,
  parseThreadLinkHref,
  replaceThreadLinks,
  threadLinkCandidates,
  threadLinkRefs,
} from "./threadLinks.ts";
import { relabelThreadLinks } from "./threadLinksCopy.ts";

const ref = (environmentId: string, threadId = "chat-1") => ({
  environmentId: EnvironmentId.make(environmentId),
  threadId: ThreadId.make(threadId),
});
const v1 = (threadId: string) => ({ environmentId: null, threadId: ThreadId.make(threadId) });
const local = EnvironmentId.make("local");
const titlesIn =
  (titles: Record<string, Record<string, string>>) =>
  ({ environmentId, threadId }: ScopedThreadRef) =>
    titles[environmentId]?.[threadId];
const linkUrl = (markdown: string) => {
  const paragraph = unified().use(remarkParse).parse(markdown).children[0];
  const node = paragraph?.type === "paragraph" ? paragraph.children[0] : undefined;
  return node?.type === "link" ? node.url : undefined;
};
const japanese: M = (encodedMsg, options) => {
  const english = mFallback(encodedMsg, options);
  return (
    english === "Thread no longer available" ? "スレッドは利用できなくなりました" : english
  ) as typeof english;
};

describe("thread link destinations", () => {
  it("names a v1 link's thread in the message's environment, as written and then decoded", () => {
    expect(threadLinkCandidates(v1("provider%3A1"), local)).toEqual([
      ref("local", "provider%3A1"),
      ref("local", "provider:1"),
    ]);
  });

  it("opens a v2 link only in its own environment", () => {
    const there = ref("there", "a%3A1");
    expect(threadLinkCandidates(there, local)).toEqual([there, ref("there", "a:1")]);
    expect(guessThreadLinkRef(there, [ref("elsewhere", "a%3A1"), ref("elsewhere", "a:1")])).toBe(
      null,
    );
  });
});

describe("thread links", () => {
  it("takes the ids verbatim, percent escapes included", () => {
    expect(parseThreadLinkHref("t3-thread://v1/mcp:1234")).toEqual(v1("mcp:1234"));
    expect(parseThreadLinkHref("t3-thread://v1/thread:delegated-task:mcp%3A1")).toEqual(
      v1("thread:delegated-task:mcp%3A1"),
    );
    expect(parseThreadLinkHref("t3-thread://v2/env-1/thread:a/b%3A1")).toEqual(
      ref("env-1", "thread:a/b%3A1"),
    );
  });

  it("rejects other links and an empty id", () => {
    expect(parseThreadLinkHref("https://t3.codes")).toBeNull();
    expect(parseThreadLinkHref("t3-thread://v1/")).toBeNull();
    expect(parseThreadLinkHref("t3-thread://v1/ ")).toBeNull();
    expect(parseThreadLinkHref("t3-thread://v2/env-1")).toBeNull();
    expect(parseThreadLinkHref("t3-thread://v2/env-1/")).toBeNull();
    expect(parseThreadLinkHref("t3-thread://v2//chat-1")).toBeNull();
  });

  it("titles a v2 link from its own environment and writes it with that title", () => {
    const title = titlesIn({ local: { t1: "Here" }, there: { t1: "There" } });
    expect(
      relabelThreadLinks(
        "<t3-thread://v2/there/t1> and [old](t3-thread://v2/local/t1)",
        local,
        title,
      ),
    ).toBe("[There](t3-thread://v2/there/t1) and [Here](t3-thread://v2/local/t1)");
  });

  it("turns a v2 link it cannot resolve into plain text, never the raw link", () => {
    expect(
      relabelThreadLinks(
        "<t3-thread://v2/there/t1>, <t3-thread://v2/local/t1>, [Old title](t3-thread://v2/there/t1)",
        local,
        () => undefined,
      ),
    ).toBe("Thread on another machine, Thread no longer available, Old title");
    expect(relabelThreadLinks("[Old](t3-thread://v1/t1)", local, () => undefined)).toBe(
      "[Old](t3-thread://v1/t1)",
    );
    expect(relabelThreadLinks("See <t3-thread://v1/gone>", local, () => undefined, japanese)).toBe(
      "See スレッドは利用できなくなりました",
    );
  });

  it("leaves links inside code spans and fences as written", () => {
    const markdown = [
      "Live [old](t3-thread://v1/t1), literal `[old](t3-thread://v1/t1)`.",
      "```md",
      "<t3-thread://v2/local/t1>",
      "```",
      "After <t3-thread://v2/local/t1>",
    ].join("\n");
    expect(relabelThreadLinks(markdown, local, () => "New")).toBe(
      [
        "Live [New](t3-thread://v1/t1), literal `[old](t3-thread://v1/t1)`.",
        "```md",
        "<t3-thread://v2/local/t1>",
        "```",
        "After [New](t3-thread://v2/local/t1)",
      ].join("\n"),
    );
    const nested = [
      "> > ```md",
      ">> <t3-thread://v2/local/t1>",
      ">>```",
      "> > <t3-thread://v2/local/t1>",
    ];
    expect(relabelThreadLinks(nested.join("\n"), local, () => "New")).toBe(
      [...nested.slice(0, 3), "> > [New](t3-thread://v2/local/t1)"].join("\n"),
    );
    const deepNested = "> > > > > ```\n> > > > > <t3-thread://v2/local/t1> ```";
    expect(relabelThreadLinks(deepNested, local, () => "New")).toBe(deepNested);
    const labels: Array<string | undefined> = [];
    const separated = "[Label\u2028> > example](t3-thread://v1/t1)";
    expect(replaceThreadLinks(separated, (_link, label) => void labels.push(label))).toBe(
      separated,
    );
    expect(labels).toEqual(["Label\u2028> > example"]);
    for (const escaped of ["\\``<t3-thread://v2/env-1/t1>`", "\\```<t3-thread://v2/env-1/t1>``"]) {
      expect(threadLinkRefs(escaped, local)).toEqual([]);
    }
    const indented = "    <t3-thread://v2/local/demo>\n\nSee <t3-thread://v2/local/prose>";
    expect(threadLinkRefs(indented, local)).toEqual([ref("local", "prose")]);
    expect(relabelThreadLinks(indented, local, () => "New")).toBe(
      "    <t3-thread://v2/local/demo>\n\nSee [New](t3-thread://v2/local/prose)",
    );
    expect(relabelThreadLinks("\t<t3-thread://v2/local/demo>", local, () => "New")).toBe(
      "\t<t3-thread://v2/local/demo>",
    );
    expect(relabelThreadLinks(">     <t3-thread://v2/local/demo>", local, () => "New")).toBe(
      ">     <t3-thread://v2/local/demo>",
    );
    expect(relabelThreadLinks("Intro\n    <t3-thread://v2/local/prose>", local, () => "New")).toBe(
      "Intro\n    [New](t3-thread://v2/local/prose)",
    );
  });

  it("lists the threads a message's links can name, outside code", () => {
    expect(
      threadLinkRefs(
        "<t3-thread://v2/there/t1> [a](t3-thread://v1/t%3A2) `<t3-thread://v2/code/t3>`",
        local,
      ),
    ).toEqual([ref("there", "t1"), ref("local", "t%3A2"), ref("local", "t:2")]);
  });

  it("lists a message's thread links on runtimes whose matchAll omits named groups, such as Hermes", () => {
    const matchAll = String.prototype.matchAll;
    using _hermes = vi.spyOn(String.prototype, "matchAll").mockImplementation(function (
      this: string,
      regexp: RegExp,
    ) {
      return matchAll.call(this, regexp).map((match) => {
        delete match.groups;
        return match;
      });
    });
    expect(threadLinkRefs("<t3-thread://v2/local/t1> [a](t3-thread://v2/there/t2)", local)).toEqual(
      [ref("local", "t1"), ref("there", "t2")],
    );
  });

  it("writes a titleless autolink that opens that exact thread", () => {
    const link = formatThreadLink(ref("env-1", "thread:delegated-task:mcp%3A1"));
    expect(link).toBe("<t3-thread://v2/env-1/thread:delegated-task:mcp%3A1>");
    expect(parseThreadLinkHref(link.slice(1, -1))).toEqual(
      ref("env-1", "thread:delegated-task:mcp%3A1"),
    );
  });

  it("keeps a message to open at through writing, reading and relabeling", () => {
    const at = {
      ...ref("env-1", "bot-home:b:p"),
      message: { messageId: MessageId.make("msg:1 (a)"), find: "brass lantern" },
    };
    const link = formatThreadLink(at, "Home");
    expect(link).toBe(
      "[Home](t3-thread://v2/env-1/bot-home:b:p#message=msg%3A1%20%28a%29&find=brass%20lantern)",
    );
    expect(parseThreadLinkHref(link.slice(7, -1))).toEqual(at);
    expect(threadLinkRefs(link, local)).toEqual([ref("env-1", "bot-home:b:p")]);
    expect(
      relabelThreadLinks(link, local, titlesIn({ "env-1": { "bot-home:b:p": "Renamed" } })),
    ).toBe(link.replace("[Home]", "[Renamed]"));
    const hosted = { ...at, threadId: ThreadId.make("work item"), hosted: true };
    const hostedLink = formatThreadLink(hosted, "Work item");
    expect(parseThreadLinkHref(linkUrl(hostedLink) ?? "")).toEqual(hosted);
    expect(threadLinkRefs(hostedLink, local)).toEqual([ref("env-1", "work item")]);
    // A malformed anchor still opens the thread.
    expect(parseThreadLinkHref("t3-thread://v2/env-1/t1#message=m1")).toEqual(ref("env-1", "t1"));
    expect(parseThreadLinkHref("t3-thread://v2/env-1/t1#message=%E0&find=x")).toEqual(
      ref("env-1", "t1"),
    );
  });

  it("formats a label that would otherwise break the Markdown link", () => {
    expect(formatThreadLink(ref("e", "t1"), "Fix [ci] \\ build")).toBe(
      "[Fix ci build](t3-thread://v2/e/t1)",
    );
    expect(formatThreadLink(ref("e", "t1"), " ] ")).toBe("<t3-thread://v2/e/t1>");
  });
});

describe("hosted thread links", () => {
  it("escapes every id character a sentence or path could claim, and reads it back", () => {
    const thread = ref("env.1", "thread:delegated/mcp%3A1.");
    const link = hostedThreadLink(thread);
    expect(link).toBe("https://app.t3.codes/threads/env%2E1/thread%3Adelegated%2Fmcp%253A1%2E");
    expect(parseThreadLinkHref(link)).toEqual({ ...thread, hosted: true });
    expect(hostedThreadLink(thread, "https://preview.t3.codes/")).toMatch(
      /^https:\/\/preview\.t3\.codes\/threads\//,
    );

    const literal = ref("local", "task%3A1");
    const literalUrl = hostedThreadLink(literal);
    expect(literalUrl).toBe("https://app.t3.codes/threads/local/task%253A1");
    expect(threadLinkCandidates(parseThreadLinkHref(literalUrl)!, local)).toEqual([literal]);
    expect(threadLinkRefs(literalUrl, local)).toEqual([literal]);
    expect(relabelThreadLinks(literalUrl, local, titlesIn({ local: { "task:1": "Other" } }))).toBe(
      "Thread no longer available",
    );
    expect(
      relabelThreadLinks(
        literalUrl,
        local,
        titlesIn({ local: { "task%3A1": "Literal", "task:1": "Other" } }),
      ),
    ).toBe("[Literal](t3-thread://v2/local/task%3A1)");
  });

  it("reads only a bare thread path on the hosted app", () => {
    expect(parseThreadLinkHref("https://app.t3.codes/threads/env-1/thread-1")).toEqual({
      ...ref("env-1", "thread-1"),
      hosted: true,
    });
    expect(parseThreadLinkHref("https://app.t3.codes/threads/env.1/task.foo")).toEqual({
      ...ref("env.1", "task.foo"),
      hosted: true,
    });
    expect(parseThreadLinkHref("https://app.t3.codes/threads/local/task.")).toBeNull();
    expect(parseThreadLinkHref("https://app.t3.codes/threads/env-1/thread-1?prompt=go")).toBeNull();
    expect(parseThreadLinkHref("https://app.t3.codes/threads/env-1/thread-1/extra")).toBeNull();
    expect(parseThreadLinkHref("https://app.t3.codes/threads/env-1")).toBeNull();
    expect(parseThreadLinkHref("https://app.t3.codes/env-1/thread-1")).toBeNull();
    expect(parseThreadLinkHref("https://evil.test/threads/env-1/thread-1")).toBeNull();
  });

  it("titles hosted links in every Markdown form and writes them as v2 links", () => {
    const title = titlesIn({ there: { t1: "There" }, local: { "task.foo": "Dotted" } });
    expect(
      relabelThreadLinks(
        [
          "See https://app.t3.codes/threads/there/t1.",
          "See https://app.t3.codes/threads/local/task.foo.",
          "[old](https://app.t3.codes/threads/there/t1)",
          "<https://app.t3.codes/threads/there/t1>",
          "`https://app.t3.codes/threads/there/t1`",
          "https://app.t3.codes/threads/there/t1?prompt=go",
          "https://app.t3.codes/threads/local/task.foo?prompt=go",
          "https://app.t3.codes/threads/local/task.foo/extra",
        ].join("\n"),
        local,
        title,
      ),
    ).toBe(
      [
        "See [There](t3-thread://v2/there/t1).",
        "See [Dotted](t3-thread://v2/local/task.foo).",
        "[There](t3-thread://v2/there/t1)",
        "[There](t3-thread://v2/there/t1)",
        "`https://app.t3.codes/threads/there/t1`",
        "https://app.t3.codes/threads/there/t1?prompt=go",
        "https://app.t3.codes/threads/local/task.foo?prompt=go",
        "https://app.t3.codes/threads/local/task.foo/extra",
      ].join("\n"),
    );
    expect(
      relabelThreadLinks("https://app.t3.codes/threads/there/t1", local, () => undefined),
    ).toBe("Thread on another machine");
    expect(threadLinkRefs("Open https://app.t3.codes/threads/there/t%3A1", local)).toEqual([
      ref("there", "t:1"),
    ]);
    expect(threadLinkRefs("https://app.t3.codes/threads/local/task.foo", local)).toEqual([
      ref("local", "task.foo"),
    ]);
    expect(threadLinkRefs("https://app.t3.codes/threads/local/task.foo?prompt=go", local)).toEqual(
      [],
    );
  });

  it("leaves a hosted link that is part of another link as written", () => {
    const hosted = "https://app.t3.codes/threads/there/t1";
    const relabeled = "[There](t3-thread://v2/there/t1)";
    const title = titlesIn({ there: { t1: "There" } });
    for (const [markdown, expected] of [
      [`https://example.com/?next=${hosted}`],
      [`[Example](https://example.com/?next=${hosted})`],
      [`[ ${hosted} ](https://example.com)`],
      [`[${hosted}](<https://example.com/a b> "Title")`],
      [`[${hosted}]( https://example.com "Example")`],
      [`[${hosted}](\n<https://example.com>)`],
      [`[${hosted}]( "two words")`],
      [`[${hosted}](<https://example.com/a\\>b>)`],
      [
        `[${hosted}]( https://example.com/a(b(c))) ${hosted}`,
        `[${hosted}]( https://example.com/a(b(c))) ${relabeled}`,
      ],
      [
        `[${hosted}](https://example.com/a\\(b) ${hosted}`,
        `[${hosted}](https://example.com/a\\(b) ${relabeled}`,
      ],
      [
        `[${hosted}](https://example.com/a(b ${hosted})`,
        `[${relabeled}](https://example.com/a(b ${relabeled})`,
      ],
      [
        `[${hosted}]( https://example.com) ${hosted}`,
        `[${hosted}]( https://example.com) ${relabeled}`,
      ],
      [`[${hosted}](t3-thread://v2/local/id "Title")`],
      [`[a](https://example.com/x_(y)) ${hosted}`, `[a](https://example.com/x_(y)) ${relabeled}`],
      [`(${hosted}) **${hosted}**`, `(${relabeled}) **${relabeled}**`],
      [`[[[ [old](${hosted})`, `[[[ ${relabeled}`],
      [`\\\\[old](${hosted})`, `\\\\${relabeled}`],
      [`\\\\\\\\[old](${hosted})`, `\\\\\\\\${relabeled}`],
      [`\\[old](${hosted})`, `\\[old](${relabeled})`],
      [`\\[ ${hosted} ](https://example.com)`, `\\[ ${relabeled} ](https://example.com)`],
      ["\\[old](t3-thread://v2/there/t1) \\<t3-thread://v2/there/t1>"],
    ] as const) {
      expect(relabelThreadLinks(markdown, local, title)).toBe(expected ?? markdown);
      expect(threadLinkRefs(markdown, local)).toEqual(
        expected === undefined ? [] : [ref("there", "t1")],
      );
    }
  });

  it("rewrites a hosted link after many unclosed website links", () => {
    const openers = "[x](".repeat(50_000);
    expect(replaceThreadLinks(`${openers} <t3-thread://v2/local/prose>`, () => "linked")).toBe(
      `${openers} linked`,
    );
  });

  it("keeps Markdown reference link definitions intact when relabeling", () => {
    const hosted = "https://app.t3.codes/threads/local/demo";
    for (const markdown of [
      `[Review][thread]\n\n[thread]: ${hosted}`,
      `[Review][thread]\n\n[thread]:${hosted}`,
      `[Review][thread]\n\n[thread]: <${hosted}>`,
      `[Review][thread]\n\n[thread]: <t3-thread://v2/local/demo>`,
      `[Review][thread]\n\n[thread]:\n  ${hosted}`,
      `[Review][thread]\n\n  [thread]: ${hosted} "Demo"`,
      `> [Review][thread]\n>\n> [thread]: ${hosted}`,
    ]) {
      for (const title of [() => "Demo", () => undefined]) {
        expect(relabelThreadLinks(markdown, local, title)).toBe(markdown);
      }
    }

    const withLiveAfter = `[Review][thread]\n\n[thread]: ${hosted}\n\nSee ${hosted}`;
    expect(relabelThreadLinks(withLiveAfter, local, () => "Demo")).toBe(
      `[Review][thread]\n\n[thread]: ${hosted}\n\nSee [Demo](t3-thread://v2/local/demo)`,
    );

    for (const markdown of [
      `[${hosted}][site]\n\n[site]: https://example.com`,
      `![${hosted}][site]\n\n[site]: https://example.com`,
    ]) {
      expect(relabelThreadLinks(markdown, local, () => "Demo")).toBe(markdown);
      expect(threadLinkRefs(markdown, local)).toEqual([]);
    }
    const labelWithLiveAfter = `[${hosted}][site]\n\n[site]: https://example.com\n\n${hosted}`;
    expect(relabelThreadLinks(labelWithLiveAfter, local, () => "Demo")).toBe(
      `[${hosted}][site]\n\n[site]: https://example.com\n\n[Demo](t3-thread://v2/local/demo)`,
    );

    const paragraphContinuation = `Intro\n[thread]: ${hosted}`;
    expect(relabelThreadLinks(paragraphContinuation, local, () => "Demo")).toBe(
      `Intro\n[thread]: [Demo](t3-thread://v2/local/demo)`,
    );
  });

  it("keeps relabeled links navigable when the thread id contains a space", () => {
    const thread = ref("local", "work item");
    const titles = titlesIn({ local: { "work item": "Review", "work%20item": "Encoded" } });

    const relabeled = relabelThreadLinks(hostedThreadLink(thread), local, titles);
    expect(parseThreadLinkHref(linkUrl(relabeled) ?? "")).toEqual({ ...thread, hosted: true });
    expect(threadLinkRefs(relabeled, local)).toEqual([thread]);

    const v1Relabeled = relabelThreadLinks("[old](t3-thread://v1/work%20item)", local, titles);
    expect(linkUrl(v1Relabeled)).toBe("t3-thread://v1/work%20item");
    expect(formatThreadLink(v1("work item"))).toBe("<t3-thread://v1/work%20item>");
  });
});
