import { assertEquals } from "jsr:@std/assert@1.0.13";
import { hideHome, homeFolder } from "./home_paths.ts";

/** The home folders each list runs with: "" is a run that can't read HOME. */
const HOMES = ["/Users/sam", "/home/dev", "/Users/jo.van-dyk", ""];

/** Changed the same way whatever this computer's own home folder is. */
const MUST_CHANGE: Array<[string, string]> = [
  ["cd /Users/bob/dev/x && make", "cd ~/dev/x && make"],
  ["cd /Users/bob", "cd ~"],
  ["ls '/Users/bob'", "ls '~'"],
  ["It is in /Users/bob.", "It is in ~."],
  ["/Users/samantha/x", "~/x"],
  ["PATH=/Users/bob/bin:/home/amy/bin", "PATH=~/bin:~/bin"],
  ["scp a host:/home/amy/x .", "scp a host:~/x ."],
  ["docker run -v/Users/bob/x:/x", "docker run -v~/x:/x"],
  ["open file:///Users/bob/a.jsonl", "open ~/a.jsonl"],
  ["[a](file://localhost/home/amy/a)", "[a](~/a)"],
  ["file:///tmp/a.log", "/tmp/a.log"],
  ["file://box.local/Users/bob/x", "~/x"],
  ["file://Users/bob/x", "~/x"],
  ["file://home/amy/x", "~/x"],
  [String.raw`sed 's/\/Users\/bob\/dev/X/' a`, String.raw`sed 's/~\/dev/X/' a`],
  [String.raw`{"p":"\/home\/amy\/x"}`, String.raw`{"p":"~\/x"}`],
  [String.raw`printf 'a\n/Users/bob/x'`, String.raw`printf 'a\n~/x'`],
  ["?path=%2FUsers%2Fbob%2Fx", "?path=~%2Fx"],
  ["~/.claude/projects/-Users-bob-dev-x/a", "~/.claude/projects/~-dev-x/a"],
  ["-Users-bob", "~"],
  ["sessions/--Users-bob-dev-x--/a", "sessions/-~-dev-x--/a"],
  ["tmp-501--Users-bob-dev", "tmp-501-~-dev"],
];

/** Left exactly as it is, whatever this computer's own home folder is. */
const MUST_STAY = [
  "src/home/components/x",
  "./home/x",
  "app/Users/Controller.php",
  String.raw`sed 's/src\/home\/x/y/'`,
  "https://example.com/home/about",
  "https://example.com/home/developers",
  "https://ampcode.com/threads/T-00000000-0000-0000-0000-000000000001",
  "my-home-page",
  "my-home-device",
  "--home-dir /opt/x",
  "~/dev/x",
  "~-dev-x",
  "/Users/Shared/x",
  "list /Users and /home",
  "the file:// scheme",
  "New-Users-guide",
  "",
];

for (const home of HOMES) {
  Deno.test(`home folders are hidden, and nothing else changes, with home "${home}"`, () => {
    for (const [from, to] of MUST_CHANGE) {
      assertEquals(hideHome(from, home), to, from);
    }
    for (const text of MUST_STAY) assertEquals(hideHome(text, home), text);
  });
}

Deno.test("this computer's own home folder is hidden wherever it stands and however it is written", () => {
  const cases: Array<[string, string, string]> = [
    [
      "/Users/sam",
      "/System/Volumes/Data/Users/sam/x",
      "/System/Volumes/Data~/x",
    ],
    ["/Users/sam", "vscode://file/Users/sam/x", "vscode://file~/x"],
    ["/Users/sam", "/users/SAM/x", "~/x"],
    ["/Users/sam/", "/Users/sam/x", "~/x"],
    ["/srv/home/sam", "look in /srv/home/sam.", "look in ~."],
    ["/srv/home/sam", "/srv/home/sam/x", "~/x"],
    ["/srv/home/sam", "%2Fsrv%2Fhome%2Fsam%2Fx", "~%2Fx"],
    ["/srv/home/sam", String.raw`s/\/srv\/home\/sam\/x/`, String.raw`s/~\/x/`],
    ["/Users/sam", "file://Users/sam/dev/x", "~/dev/x"],
    ["/Users/sam", "file://mac.local/Users/sam/x", "~/x"],
    ["/home/dev", "file://home/dev/x", "~/x"],
    ["/opt/people/sam", "file://opt/people/sam/x", "~/x"],
    ["/opt/people/sam", "file:///opt/people/sam/x", "~/x"],
    ["/Users/bob smith", "file:///Users/bob%20smith/x", "~/x"],
    ["/Users/José", "file:///Users/Jos%C3%A9/x", "~/x"],
    ["/srv/home/sam", "p/-srv-home-sam-dev-x/a", "p/~-dev-x/a"],
    ["/srv/home/sam", "/srv/home/samantha/x", "/srv/home/samantha/x"],
    ["/home/dev", "p/-home-dev-app/a", "p/~-app/a"],
    ["/home/dev", "my-home-dev-box", "my-home-dev-box"],
    ["/Users/jo.van-dyk", "p/-Users-jo-van-dyk-dev-x/a", "p/~-dev-x/a"],
    ["/Users/jo.van-dyk", "p/--Users-jo.van-dyk-dev-x--/a", "p/-~-dev-x--/a"],
    ["/Users/jo.van-dyk", "p/-Users-jo-van-dykstra", "p/~-van-dykstra"],
  ];
  for (const [home, from, to] of cases) {
    assertEquals(hideHome(from, home), to, from);
  }
});

Deno.test("a home folder that names nobody is not searched for", () => {
  assertEquals(hideHome("/root/x and /", "/root"), "/root/x and /");
  assertEquals(hideHome("a/b/c", "/"), "a/b/c");
});

Deno.test("the home folder is HOME, or none when it can't be read without asking", () => {
  const { state } = Deno.permissions.querySync({
    name: "env",
    variable: "HOME",
  });
  const home = state === "granted" ? Deno.env.get("HOME") ?? "" : "";
  assertEquals(homeFolder(), home);
  if (home) assertEquals(hideHome(`${home}/x`), "~/x");
});
