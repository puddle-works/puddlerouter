/**
 * Keeps home folders out of text that leaves this computer. A home folder
 * names its owner, and the text of a request is copied into other places.
 *
 * Known limits: a bare user name with no path around it stays. So do two forms
 * of someone else's home folder: one in the middle of a longer path or link,
 * where `/home/` is often no home folder, and what follows a hyphen or dot in
 * their name in a slug, which doesn't say where the name ends. A path escaped or
 * encoded twice, or with its name's own dot or space escaped, may keep the name.
 *
 * @module
 */

/** Ends a path's last part: nothing that could be more of the same name. */
const PATH_END = String.raw`(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}_-])`;
/** Ends a slug's name. A hyphen is the slug's own separator. */
const SLUG_END = String.raw`(?![\p{L}\p{N}_]|\.[\p{L}\p{N}_])`;

/** A link to a local file, up to its path: `file://`, and a host if it has one. */
const FILE_LINK = /\bfile:(?:\/(?=~)|\/\/[\w.-]*(?=[/~]))/gi;
/** A link with a slash too few, whose first folder looks like a host. */
const SHORT_FILE_LINK = /\bfile:\/\/(?=(?:Users|home)\/)/gi;

/** Where a path starts: not in the middle of another path, a name or a link. */
const PATH_START = [
  String.raw`(?<![\p{L}\p{N}_.~/)}\]\\-])`,
  String.raw`(?<=(?:^|\s)-\p{L})`, // straight after an option: -v/Users/...
  String.raw`(?<=\\[nrt])`, // after a written-out line break or tab
  String.raw`(?<=/)(?=\\/)`, // escaped in a sed pattern: s/\/Users\/...
].join("|");
/** A slash as it is, escaped (`\/`) or percent-encoded. */
const SLASH = String.raw`(?:\\?/|%2F)`;
const NOT_NAME = String.raw`\s/\\'"\x60:;,&|<>(){}\[\]$*?#!=%…`;

/** Any home folder at the start of a path. */
const HOME_PATH = new RegExp(
  `(?:${PATH_START})${SLASH}(?:Users|home)${SLASH}(?!Shared${PATH_END})` +
    `[^${NOT_NAME}]*[^${NOT_NAME}.]`,
  "gu",
);

/** Any macOS home folder at the start of a project slug. */
const HOME_SLUG = new RegExp(
  String
    .raw`(?<![\p{L}\p{N}_])-Users-(?!Shared${SLUG_END})[\p{L}\p{N}_]+`,
  "gu",
);

const literal = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/** Patterns for one known home folder, wherever it stands in the text. */
function ownHome(home: string): RegExp[] {
  const path = home.replace(/\/+$/, "");
  // "/root" and the like name nobody.
  if (!/^\/[^/]+\/./.test(path)) return [];
  const slugs = new Set([
    path.replaceAll("/", "-"), // Pi
    path.replace(/[^A-Za-z0-9]/g, "-"), // Claude Code
  ]);
  // "my-home-dev-box" is a name, not a slug of /home/dev.
  const slugStart = path.startsWith("/Users/") ? "" : String
    .raw`(?<![\p{L}\p{N}])`;
  return [
    ...[
      path,
      path.replaceAll("/", "\\/"),
      encodeURI(path),
      encodeURIComponent(path),
    ].map((p) => new RegExp(literal(p) + PATH_END, "giu")),
    ...[...slugs].map((s) =>
      new RegExp(slugStart + literal(s) + SLUG_END, "gu")
    ),
  ];
}

/** This computer's home folder, or "" when it can't be read without asking. */
export function homeFolder(): string {
  const { state } = Deno.permissions.querySync({
    name: "env",
    variable: "HOME",
  });
  return state === "granted" ? Deno.env.get("HOME") ?? "" : "";
}

/**
 * `text` with every home folder written as `~`: in paths, in `file://` links
 * (which become plain paths) and in project slugs such as `-Users-<name>-app`.
 */
export function hideHome(text: string, home: string = homeFolder()): string {
  let out = text.replace(SHORT_FILE_LINK, "file:///");
  // Before the links: a link with a slash too few holds this home's first folder.
  for (const re of ownHome(home)) out = out.replace(re, "~");
  return out.replace(FILE_LINK, "").replace(HOME_PATH, "~")
    .replace(HOME_SLUG, "~");
}
