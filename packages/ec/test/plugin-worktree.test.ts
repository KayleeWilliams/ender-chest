import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
} from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { ec, gitInit, pluginFixture, write } from "./fixture.ts";

const drop = (...trees: string[]) => [
  "worktree",
  "drop",
  ...trees.flatMap((tree) => ["--path", tree]),
  "--json",
];

const identity = (dir: string) => {
  const info = statSync(dir);
  return [info.dev, info.ino];
};

const fixture = () => {
  const f = pluginFixture("[plugins.worktree]\n");
  const root = realpathSync(f.root);
  const main = path.join(root, "main");
  const linked = path.join(root, "linked tree");
  const queue = path.join(f.home, ".config/ender-chest/worktree-cleanup");
  const staging = () =>
    readdirSync(root).filter((name) => name.startsWith(".ec-drop-"));
  gitInit(main);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: main, encoding: "utf-8", env: f.env });
  write(main, ".gitignore", "node_modules/\n.cache/\n");
  write(main, "tracked", "original");
  git("add", ".");
  git("commit", "-qm", "Example");
  git("worktree", "add", "-qb", "feature", linked);
  return { ...f, git, linked, main, queue, root, staging };
};

describe("worktree drop", () => {
  it("releases multiple branches and removes entire checkouts, including ignored files", async () => {
    const f = fixture();
    const second = path.join(f.root, "second");
    f.git("worktree", "add", "-qb", "other", second);
    write(f.linked, "node_modules/pkg/file", "ignored");
    write(f.linked, ".cache/build", "ignored too");
    symlinkSync(f.main, path.join(f.linked, ".cache/main"));
    const r = f.run(drop("linked tree", second));
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(JSON.parse(r.stdout).data.removed).toEqual(["linked tree", second]);
    expect(existsSync(f.linked)).toBe(false);
    expect(existsSync(second)).toBe(false);
    f.git("worktree", "add", "-q", f.linked, "feature");
    f.git("worktree", "add", "-q", second, "other");
    await expect.poll(f.staging, { timeout: 5000 }).toEqual([]);
    expect(readFileSync(path.join(f.main, "tracked"), "utf-8")).toBe(
      "original"
    );
    expect(existsSync(path.join(f.linked, ".cache"))).toBe(false);
  });

  it("refuses primary, symlinked, locked and dirty worktrees", () => {
    const f = fixture();
    const link = path.join(f.root, "alias");
    symlinkSync(f.linked, link);
    const refuse = (tree: string, message: string) => {
      const r = f.run(drop(tree));
      expect(r.status, r.stdout).toBe(1);
      expect(JSON.parse(r.stdout).message).toContain(message);
      expect(existsSync(path.join(f.linked, ".git"))).toBe(true);
    };
    refuse(f.main, "primary");
    refuse(link, "symlink");
    f.git("worktree", "lock", f.linked);
    refuse(f.linked, "locked");
    f.git("worktree", "unlock", f.linked);
    write(f.linked, "new", "keep");
    refuse(f.linked, "untracked");
    f.git("-C", f.linked, "add", "new");
    refuse(f.linked, "Uncommitted");
    write(f.linked, "tracked", "changed");
    refuse(f.linked, "Uncommitted");
    expect(f.staging()).toEqual([]);
  });

  it("protects the current directory, nested worktrees and submodules", () => {
    const f = fixture();
    const inside = path.join(f.linked, ".cache");
    mkdirSync(inside);
    const r = spawnSync(ec, drop(f.linked), {
      cwd: inside,
      encoding: "utf-8",
      env: f.env,
    });
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).message).toContain("outside");
    write(f.linked, ".gitmodules", "");
    expect(JSON.parse(f.run(drop(f.linked)).stdout).message).toContain(
      "submodules"
    );
    f.git("worktree", "add", "-q", "--detach", path.join(inside, "child"));
    expect(JSON.parse(f.run(drop(f.linked)).stdout).message).toContain(
      "nested"
    );
    expect(f.staging()).toEqual([]);
  });

  it("refuses to remove a checkout with an active setup lock", () => {
    const f = fixture();
    const meta = f
      .git("-C", f.linked, "rev-parse", "--absolute-git-dir")
      .trim();
    const r = spawnSync(
      "python3",
      [
        "-I",
        "-c",
        `import fcntl, subprocess, sys
with open(sys.argv[1], "a") as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    sys.exit(subprocess.call(sys.argv[2:]))`,
        path.join(meta, "t3-setup.lock"),
        ec,
        ...drop(f.linked),
      ],
      { cwd: f.root, encoding: "utf-8", env: f.env, timeout: 10_000 }
    );
    expect(r.status, r.stderr).toBe(1);
    expect(JSON.parse(r.stdout).message).toContain("in progress");
    expect(existsSync(f.linked)).toBe(true);
  });

  it("restores the registered checkout and all its files when Git refuses removal", () => {
    const f = fixture();
    const file = write(f.linked, ".cache/build", "ignored");
    const tools = f.fake(
      "git",
      `
      const args = process.argv.slice(2);
      if (args[0] === "worktree" && args[1] === "remove") {
        console.error("removal refused");
        process.exit(1);
      }
      process.exit(require("node:child_process").spawnSync("/usr/bin/git", args, { stdio: "inherit" }).status);
    `
    );
    const r = f.run(drop(f.linked), tools);
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).message).toContain("removal refused");
    expect(f.git("-C", f.linked, "branch", "--show-current").trim()).toBe(
      "feature"
    );
    expect(f.git("worktree", "list", "--porcelain")).toContain(f.linked);
    expect(readFileSync(file, "utf-8")).toBe("ignored");
    expect(f.staging()).toEqual([]);
    expect(readdirSync(f.queue)).toEqual([]);
  });

  it("reports partial success in order and stops after the first failure", async () => {
    const f = fixture();
    const second = path.join(f.root, "second");
    f.git("worktree", "add", "-q", "--detach", second);
    const r = f.run(drop(f.linked, f.main, second));
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout)).toMatchObject({
      data: { removed: [f.linked] },
      ok: false,
    });
    expect(existsSync(f.linked)).toBe(false);
    expect(existsSync(second)).toBe(true);
    await expect.poll(f.staging, { timeout: 5000 }).toEqual([]);
  });

  it("retries interrupted cleanup without deleting unrelated or replaced siblings", async () => {
    const f = fixture();
    mkdirSync(f.queue, { mode: 0o700, recursive: true });
    const record = (name: string, replaced: boolean) => {
      const parent = path.join(f.root, name);
      const files = path.join(parent, "files");
      write(files, "saved", "data");
      write(
        f.queue,
        name,
        JSON.stringify([
          f.root,
          identity(parent),
          replaced ? [0, 0] : identity(files),
        ])
      );
    };
    record(".ec-drop-interrupted", false);
    record(".ec-drop-replaced", true);
    write(f.root, ".ec-drop-unrelated/saved", "keep");
    symlinkSync(f.main, path.join(f.root, ".ec-drop-link"));
    write(
      f.queue,
      ".ec-drop-link",
      JSON.stringify([f.root, identity(f.main), [0, 0]])
    );
    const r = f.run(drop(f.linked));
    expect(r.status, r.stdout).toBe(0);
    await expect
      .poll(() => f.staging().toSorted(), { timeout: 5000 })
      .toEqual([".ec-drop-link", ".ec-drop-replaced", ".ec-drop-unrelated"]);
    expect(existsSync(path.join(f.root, ".ec-drop-replaced/files/saved"))).toBe(
      true
    );
    expect(existsSync(path.join(f.main, "tracked"))).toBe(true);
  });
});
