// The Motmot packages are built as sibling repositories and aren't on npm.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
// The pixel grid and Inspector PRs share a base. Only Inspector adds files in
// src/inspector; take that directory from its own revision until both land.
const packages = [
  [
    "lideming/motmot",
    "ece3dd25603f22913f164b80d10ccd2056843984",
    "619ea8f027dc5316ec30f4e3a8fca3ee7cf11d55",
  ],
  ["yamiyang/motmot-layout", "3bafce997b2bcd4427f90f4ec5d41b54e85514d8"],
  ["yamiyang/motmot-text", "14de0bc57da471bcc40c272d0f9a2d32a0c435cf"],
  ["lideming/motmot-ui", "e2a63bbb655191e40aa1693caa3e3f00b1c94e59"],
];
for (const [repo, revision, inspector] of packages) {
  const cwd = resolve(".motmot/node_modules", repo.split("/")[1]);
  const version = [revision, inspector].filter(Boolean).join(" ");
  const stamp = resolve(cwd, "dist/.version");
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "inherit" });
  if (!existsSync(stamp) || readFileSync(stamp, "utf8") !== version) {
    mkdirSync(cwd, { recursive: true });
    if (!existsSync(resolve(cwd, ".git"))) git("init", "-q");
    git(
      "fetch",
      "--depth=1",
      `https://github.com/${repo}.git`,
      revision,
      ...(inspector ? [inspector] : []),
    );
    git("checkout", "--detach", revision);
    if (inspector)
      git("restore", `--source=${inspector}`, "--worktree", "src/inspector");
  } else if (
    process.env.MOTMOT_REBUILD !== "1" &&
    existsSync(resolve(cwd, "dist/index.js"))
  ) {
    continue;
  }
  console.log(`Building ${repo} ${revision.slice(0, 8)}`);
  execFileSync(
    process.execPath,
    [tsc, "-p", ".", "--module", "es2015", "--target", "es2022"],
    { cwd, stdio: "inherit" },
  );
  writeFileSync(stamp, version);
}
