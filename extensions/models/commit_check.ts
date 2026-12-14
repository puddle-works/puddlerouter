/**
 * Adds the outside-chat checks to `@puddleworks/puddlerouter` (issue #20):
 * the same yes/no question the router's `decide` step asks Jev, asked about
 * a commit's subject line and a pull request's title and description.
 *
 * `commitLoad` and `prLoad` read the text from files (git and the GitHub
 * workflow pass paths, never the text itself), do the checks that need no
 * judge — an empty subject, title or description, a subject or title over 72
 * characters, a subject ending in a full stop — and compose the question for
 * each piece. `commitReply` and `prReply` turn the code checks' warnings and
 * Jev's answers into one advisory reply: `warn` with the warning lines, or
 * `pass` saying nothing.
 *
 * The checks never block. A confident no from Jev only warns, and the reply
 * is built whether or not Jev answered: a failed or skipped judge step
 * leaves the code checks' warnings and nothing else.
 *
 * Output: a `commitCheck` and a `prCheck` resource (the text, the questions
 * and the code checks' warnings) and a `commitReply` and a `prReply` resource
 * (`{action, text}` plus the answers they came from). The commit-msg hook
 * prints `commitReply`'s lines; the pr-check workflow comments `prReply`'s.
 *
 * Each question has a labelled eval set in docs/route-eval/, scored with the
 * decision-eval workflow at an answer cut-off of 0.8 before go-live.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { type Answer, ANSWERS, decisionAnswer } from "./puddlerouter.ts";

/** The longest subject or title that gets no length warning. */
export const MAX_SUBJECT = 72;
/** The longest piece of text Jev is asked about; the rest is not judged. */
export const MAX_TEXT = 2000;

/** The question asked about a commit's subject line. */
export function commitQuestion(subject: string): string {
  return `is this a good commit message: '${subject}'?`;
}

/** The question asked about a pull request's title. */
export function prTitleQuestion(title: string): string {
  return `is this pull request title descriptive: '${title}'?`;
}

/** The question asked about a pull request's description. */
export function prDescriptionQuestion(description: string): string {
  return `does this pull request description say what changed and why: '${description}'?`;
}

/**
 * The subject of a raw commit message: the first line that is not blank and
 * not a `#` comment, trimmed. Git's template comments and the blank line
 * after the subject are ignored.
 */
export function commitSubject(message: string): string {
  for (const line of message.split("\n")) {
    if (line.startsWith("#")) continue;
    const trimmed = line.trim();
    if (trimmed !== "") return trimmed;
  }
  return "";
}

/** The code checks' warnings for a subject; empty when it needs none. */
export function commitWarnings(subject: string): string[] {
  const warnings: string[] = [];
  if (subject === "") return ["the commit message has no subject line"];
  if (subject.length > MAX_SUBJECT) {
    warnings.push(
      `the subject is ${subject.length} characters; ${MAX_SUBJECT} is the limit`,
    );
  }
  if (subject.endsWith(".")) warnings.push("the subject ends with a full stop");
  return warnings;
}

/** The code checks' warnings for a pull request title; empty when it needs none. */
export function prTitleWarnings(title: string): string[] {
  if (title === "") return ["the pull request has no title"];
  if (title.length > MAX_SUBJECT) {
    return [
      `the title is ${title.length} characters; ${MAX_SUBJECT} is the limit`,
    ];
  }
  return [];
}

/** The code checks' warnings for a pull request description; empty when it needs none. */
export function prDescriptionWarnings(description: string): string[] {
  if (description === "") {
    return ["the pull request has no description; say what changed and why"];
  }
  return [];
}

/** What `commitLoad` stores. */
export const CommitCheckSchema = z.object({
  /** The subject line, as git will keep it. */
  subject: z.string(),
  /** The question the judge step asks Jev about the subject. */
  question: z.string(),
  /** The code checks' warnings for the subject. */
  warnings: z.array(z.string()),
  /** False when the subject is empty or over the cap, so Jev is not asked. */
  judgeable: z.boolean(),
  loadedAt: z.iso.datetime(),
});
/** The stored commit check. */
export type CommitCheck = z.infer<typeof CommitCheckSchema>;

/** What `prLoad` stores. */
export const PrCheckSchema = z.object({
  /** The pull request's title. */
  title: z.string(),
  /** The pull request's description. */
  description: z.string(),
  /** The question the judgeTitle step asks Jev about the title. */
  titleQuestion: z.string(),
  /** The question the judgeDescription step asks Jev about the description. */
  descriptionQuestion: z.string(),
  /** The code checks' warnings, the title's first. */
  warnings: z.array(z.string()),
  /** False when the title is empty or over the cap, so Jev is not asked. */
  titleJudgeable: z.boolean(),
  /** False when the description is empty or over the cap, so Jev is not asked. */
  descriptionJudgeable: z.boolean(),
  loadedAt: z.iso.datetime(),
});
/** The stored pull request check. */
export type PrCheck = z.infer<typeof PrCheckSchema>;

/** The check of one commit message, from its raw text. */
export function loadCommitCheck(message: string): CommitCheck {
  const subject = commitSubject(message);
  return {
    subject,
    question: commitQuestion(subject),
    warnings: commitWarnings(subject),
    judgeable: subject !== "" && subject.length <= MAX_TEXT,
    loadedAt: new Date().toISOString(),
  };
}

/** The check of one pull request, from its title and description. */
export function loadPrCheck(title: string, description: string): PrCheck {
  return {
    title,
    description,
    titleQuestion: prTitleQuestion(title),
    descriptionQuestion: prDescriptionQuestion(description),
    warnings: [
      ...prTitleWarnings(title),
      ...prDescriptionWarnings(description),
    ],
    titleJudgeable: title !== "" && title.length <= MAX_TEXT,
    descriptionJudgeable: description !== "" && description.length <= MAX_TEXT,
    loadedAt: new Date().toISOString(),
  };
}

/** What `commitReply` stores, and what the hook prints when it warns. */
export const CommitReplySchema = z.object({
  /** warn when there are warning lines; pass when there are none. */
  action: z.enum(["warn", "pass"]),
  /** The warning lines, one per line. */
  text: z.string(),
  /** The subject the reply is about. */
  subject: z.string(),
  /** Jev's answer; null if it was not asked. */
  answer: z.enum(ANSWERS).nullable(),
  /** Jev's probability that the subject is a good commit message; null if not asked. */
  yes: z.number().nullable(),
  answerCutoff: z.number(),
  repliedAt: z.iso.datetime(),
});
/** The stored commit reply. */
export type CommitReply = z.infer<typeof CommitReplySchema>;

/** What `prReply` stores, and what the GitHub workflow comments when it warns. */
export const PrReplySchema = z.object({
  /** warn when there are warning lines; pass when there are none. */
  action: z.enum(["warn", "pass"]),
  /** The warning lines, one per line. */
  text: z.string(),
  /** The title the reply is about. */
  title: z.string(),
  /** The description the reply is about. */
  description: z.string(),
  /** Jev's answer about the title; null if it was not asked. */
  titleAnswer: z.enum(ANSWERS).nullable(),
  /** Jev's answer about the description; null if it was not asked. */
  descriptionAnswer: z.enum(ANSWERS).nullable(),
  /** Jev's probability that the title is descriptive; null if not asked. */
  titleYes: z.number().nullable(),
  /** Jev's probability that the description says what changed and why; null if not asked. */
  descriptionYes: z.number().nullable(),
  answerCutoff: z.number(),
  repliedAt: z.iso.datetime(),
});
/** The stored pull request reply. */
export type PrReply = z.infer<typeof PrReplySchema>;

interface ReplyArgs {
  /** Jev's probability of yes; null or missing when it was not asked. */
  yes?: number | null;
  /** A yes needs `yes` at or above this, a no at or below 1 minus this. */
  answerCutoff: number;
}

/**
 * Jev's answer to one judged piece of text and its no-line, if it gave a
 * confident no. An unsure or missing answer gives no line, so the checks
 * fail open; the caller puts the code checks' warnings in front.
 */
function replyLines(
  noText: (sure: number) => string,
  args: ReplyArgs,
): { answer: Answer | null; line: string } {
  const yes = args.yes ?? null;
  const answer = yes === null ? null : decisionAnswer(yes, args.answerCutoff);
  if (answer !== "no") return { answer, line: "" };
  const sure = Math.round((1 - (yes as number)) * 100);
  return { answer, line: noText(sure) };
}

/** The advisory reply for one commit, warn-only whatever Jev said. */
export function buildCommitReply(args: {
  subject: string;
  warnings: string[];
  yes?: number | null;
  answerCutoff: number;
}): CommitReply {
  const { answer, line } = replyLines(
    (sure) => `Jev says this is not a good commit message (${sure}% sure)`,
    args,
  );
  const lines = [...args.warnings, ...line ? [line] : []];
  const yes = args.yes ?? null;
  return {
    action: lines.length ? "warn" : "pass",
    text: lines.join("\n"),
    subject: args.subject,
    answer,
    yes,
    answerCutoff: args.answerCutoff,
    repliedAt: new Date().toISOString(),
  };
}

/** The advisory reply for one pull request, warn-only whatever Jev said. */
export function buildPrReply(args: {
  title: string;
  description: string;
  warnings: string[];
  titleYes?: number | null;
  descriptionYes?: number | null;
  answerCutoff: number;
}): PrReply {
  const title = replyLines(
    (sure) => `Jev says the title is not descriptive (${sure}% sure)`,
    { yes: args.titleYes, answerCutoff: args.answerCutoff },
  );
  const description = replyLines(
    (sure) =>
      `Jev says the description does not say what changed and why (${sure}% sure)`,
    { yes: args.descriptionYes, answerCutoff: args.answerCutoff },
  );
  const lines = [
    ...args.warnings,
    ...title.line ? [title.line] : [],
    ...description.line ? [description.line] : [],
  ];
  return {
    action: lines.length ? "warn" : "pass",
    text: lines.join("\n"),
    title: args.title,
    description: args.description,
    titleAnswer: title.answer,
    descriptionAnswer: description.answer,
    titleYes: args.titleYes ?? null,
    descriptionYes: args.descriptionYes ?? null,
    answerCutoff: args.answerCutoff,
    repliedAt: new Date().toISOString(),
  };
}

/** Arguments for `commitLoad`. */
export const CommitLoadArgsSchema = z.object({
  messageFile: z.string().min(1).describe(
    "Path of the file holding the commit message, as git passed it to the commit-msg hook.",
  ),
});
/** The arguments `commitLoad` accepts. */
export type CommitLoadArgs = z.infer<typeof CommitLoadArgsSchema>;

/** Arguments for `commitReply`. */
export const CommitReplyArgsSchema = z.object({
  subject: z.string().describe("The subject the reply is about, from `load`."),
  warnings: z.array(z.string()).describe(
    "The code checks' warnings, from `load`.",
  ),
  yes: z.number().min(0).max(1).nullable().optional().describe(
    "Jev's probability that the subject is a good commit message; null if it was not asked.",
  ),
  answerCutoff: z.number().min(0.5).max(1).default(0.8).describe(
    "A yes needs `yes` at or above this, a no at or below 1 minus this.",
  ),
});
/** The arguments `commitReply` accepts. */
export type CommitReplyArgs = z.infer<typeof CommitReplyArgsSchema>;

/** Arguments for `prLoad`. */
export const PrLoadArgsSchema = z.object({
  titleFile: z.string().min(1).describe(
    "Path of the file holding the pull request's title.",
  ),
  descriptionFile: z.string().min(1).describe(
    "Path of the file holding the pull request's description.",
  ),
});
/** The arguments `prLoad` accepts. */
export type PrLoadArgs = z.infer<typeof PrLoadArgsSchema>;

/** Arguments for `prReply`. */
export const PrReplyArgsSchema = z.object({
  title: z.string().describe("The title the reply is about, from `load`."),
  description: z.string().describe(
    "The description the reply is about, from `load`.",
  ),
  warnings: z.array(z.string()).describe(
    "The code checks' warnings, from `load`.",
  ),
  titleYes: z.number().min(0).max(1).nullable().optional().describe(
    "Jev's probability that the title is descriptive; null if it was not asked.",
  ),
  descriptionYes: z.number().min(0).max(1).nullable().optional().describe(
    "Jev's probability that the description says what changed and why; null if it was not asked.",
  ),
  answerCutoff: z.number().min(0.5).max(1).default(0.8).describe(
    "A yes needs `yes` at or above this, a no at or below 1 minus this.",
  ),
});
/** The arguments `prReply` accepts. */
export type PrReplyArgs = z.infer<typeof PrReplyArgsSchema>;

interface Context {
  logger: { info: (msg: string, props?: Record<string, unknown>) => void };
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
}

/**
 * The outside-chat checks: four methods and their resources, added to
 * `@puddleworks/puddlerouter` next to the model's own.
 */
export const extension = {
  type: "@puddleworks/puddlerouter",
  resources: {
    commitCheck: {
      description:
        "A commit message's subject, Jev's question for it and the code checks' warnings.",
      schema: CommitCheckSchema,
      lifetime: "14d" as const,
      garbageCollection: 2000,
    },
    commitReply: {
      description:
        "What the commit-msg hook prints for the last commit: warn with lines, or pass.",
      schema: CommitReplySchema,
      lifetime: "14d" as const,
      garbageCollection: 2000,
    },
    prCheck: {
      description:
        "A pull request's title and description, Jev's questions for them and the code checks' warnings.",
      schema: PrCheckSchema,
      lifetime: "14d" as const,
      garbageCollection: 2000,
    },
    prReply: {
      description:
        "What the pr-check workflow comments on the last pull request: warn with lines, or pass.",
      schema: PrReplySchema,
      lifetime: "14d" as const,
      garbageCollection: 2000,
    },
  },
  methods: [
    {
      commitLoad: {
        description:
          "Read a commit message file, take its subject, code-check it and compose Jev's question; store `commitCheck`.",
        arguments: CommitLoadArgsSchema,
        execute: async (args: CommitLoadArgs, ctx: Context) => {
          ctx.logger.info("Loading commit message", {});
          const check = loadCommitCheck(
            await Deno.readTextFile(args.messageFile),
          );
          const handle = await ctx.writeResource(
            "commitCheck",
            "commitCheck",
            check,
          );
          ctx.logger.info("Commit subject {judgeable}: {subject}", {
            judgeable: check.judgeable,
            subject: check.subject.slice(0, 80),
          });
          return { dataHandles: [handle] };
        },
      },
    },
    {
      commitReply: {
        description:
          "Turn the code checks' warnings and Jev's answer into the hook's advisory reply; store `commitReply`. Warns only.",
        arguments: CommitReplyArgsSchema,
        execute: async (args: CommitReplyArgs, ctx: Context) => {
          const reply = buildCommitReply(args);
          const handle = await ctx.writeResource(
            "commitReply",
            "commitReply",
            reply,
          );
          ctx.logger.info("Commit check {action}: {text}", {
            action: reply.action,
            text: reply.text.replace("\n", "; "),
          });
          return { dataHandles: [handle] };
        },
      },
    },
    {
      prLoad: {
        description:
          "Read a pull request's title and description files, code-check them and compose Jev's questions; store `prCheck`.",
        arguments: PrLoadArgsSchema,
        execute: async (args: PrLoadArgs, ctx: Context) => {
          ctx.logger.info("Loading pull request", {});
          const check = loadPrCheck(
            await Deno.readTextFile(args.titleFile),
            await Deno.readTextFile(args.descriptionFile),
          );
          const handle = await ctx.writeResource("prCheck", "prCheck", check);
          ctx.logger.info(
            "Pull request title {title} description {description}",
            {
              title: check.titleJudgeable,
              description: check.descriptionJudgeable,
            },
          );
          return { dataHandles: [handle] };
        },
      },
    },
    {
      prReply: {
        description:
          "Turn the code checks' warnings and Jev's answers into the workflow's advisory reply; store `prReply`. Warns only.",
        arguments: PrReplyArgsSchema,
        execute: async (args: PrReplyArgs, ctx: Context) => {
          const reply = buildPrReply(args);
          const handle = await ctx.writeResource("prReply", "prReply", reply);
          ctx.logger.info("Pull request check {action}: {text}", {
            action: reply.action,
            text: reply.text.replace("\n", "; "),
          });
          return { dataHandles: [handle] };
        },
      },
    },
  ],
};
