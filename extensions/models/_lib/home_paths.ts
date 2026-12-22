/**
 * Keeps home folders out of text that leaves this computer. A home folder
 * names its owner, and the text of a request is copied into other places.
 *
 * Known limits: a bare user name with no path around it stays, and so does the
 * rest of another person's slug after a hyphen or dot in their name, since a
 * slug doesn't say where the name ends.
 *
 * @module
 */

/** Ends a path's last part: nothing that could be more of the same name. */
const PATH_END = String.raw`(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}_-])`;
/** Ends a slug's name. A hyphen is the slug's own separator. */
const SLUG_END = String.raw`(?![\p{L}\p{N}_]|\.[\p{L}\p{N}_])`;

/** A link to a local file, up to its path. */
const FILE_LINK = /\bfile:\/\/(?:localhost)?(?=[/~])/gi;

/**
 * Any home folder at the start of a path, also with its slashes
 * percent-encoded, or straight after a one-letter option (`-v/Users/...`).
 */
const HOME_PATH = new RegExp(
  String
    .raw`(?:(?<![\p{L}\p{N}_.~/)}\]-])|(?<=(?:^|\s)-\p{L}))(?:/|%2F)(?:Users|home)(?:/|%2F)` +
    String.raw`(?!Shared${PATH_END})` +
    String
      .raw`[^\s/\\'"\x60:;,&|<>(){}\[\]$*?#!=%…]*[^\s/\\'"\x60:;,&|<>(){}\[\]$*?#!=%….]`,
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
    ...[path, encodeURIComponent(path)].map((p) =>
      new RegExp(literal(p) + PATH_END, "giu")
    ),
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
  let out = text.replace(FILE_LINK, "");
  for (const re of ownHome(home)) out = out.replace(re, "~");
  return out.replace(HOME_PATH, "~").replace(HOME_SLUG, "~");
}
