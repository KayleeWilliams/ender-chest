import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { gitInit, pluginFixture, workspaceRoot, write } from "./fixture.ts";

const example = path.join(workspaceRoot, "examples/worktrees");
const config = readFileSync(path.join(example, "ender-chest.toml"), "utf-8");

const fixture = () => {
  const f = pluginFixture(config);
  gitInit(f.repo);
  cpSync(example, path.join(f.repo, "worktrees"), { recursive: true });
  write(f.repo, "agents/shared/AGENTS.md", "# Shared\n");
  f.record("corepack");
  const tools = f.record("pnpm", "console.log(process.cwd())");
  const sync = f.run(["sync"], tools);
  expect(sync.status, sync.stderr).toBe(0);
  expect(f.takeCalls()).toBe("");

  const run = (cwd: string, ...args: string[]) =>
    spawnSync(path.join(f.home, ".local/bin/t3-work"), args, {
      cwd,
      encoding: "utf-8",
      env: { ...f.env, ...tools },
      timeout: 5000,
    });
  const checkout = (name: string) => {
    const dir = path.join(f.root, name);
    gitInit(dir);
    write(dir, "package.json", '{"packageManager":"pnpm@11.25.0"}');
    return dir;
  };
  return { ...f, checkout, run };
};

describe("worktree example", () => {
  it("enables pnpm only when its shims are free", () => {
    const f = pluginFixture(config);
    gitInit(f.repo);
    cpSync(example, path.join(f.repo, "worktrees"), { recursive: true });
    write(f.repo, "agents/shared/AGENTS.md", "# Shared\n");
    const tools = f.record("corepack");
    const other = write(f.home, ".local/bin/pnpx", "keep");
    expect(f.run(["sync"], tools).status).toBe(1);
    expect(readFileSync(other, "utf-8")).toBe("keep");
    expect(f.takeCalls()).toBe("");
    rmSync(other);
    const sync = f.run(["sync"], tools);
    expect(sync.status, sync.stderr).toBe(0);
    expect(f.takeCalls()).toBe(
      `corepack enable --install-directory ${f.home}/.local/bin pnpm\n`
    );
  });

  it("skips group installs until a project or all is selected", () => {
    const f = fixture();
    const web = f.checkout("web");
    f.checkout("api");
    write(f.repo, ".t3-repos", "web\napi\n");
    expect(f.run(f.repo, "setup").status).toBe(0);
    expect(f.run(f.repo, "setup", "../web").status).toBe(1);
    expect(f.takeCalls()).toBe("");
    const single = f.run(f.repo, "setup", "web");
    expect(single.status, single.stderr).toBe(0);
    expect(single.stdout).toContain("/web");
    const install = "pnpm install --frozen-lockfile\n";
    expect(f.takeCalls()).toBe(install);
    expect(f.run(f.repo, "setup", "all").status).toBe(0);
    expect(f.takeCalls()).toBe(install.repeat(2));
    expect(f.run(web, "setup").status).toBe(0);
    expect(f.takeCalls()).toBe(install);
    write(web, "package.json", '{"packageManager":"pnpm@latest"}');
    expect(f.run(web, "setup").status).toBe(1);
    expect(f.takeCalls()).toBe("");
  });

  it("lets Git remove only a clean linked worktree and leaves siblings alone", async () => {
    const f = fixture();
    const main = f.checkout("web");
    const tree = path.join(f.root, "web feature");
    const git = (...args: string[]) => {
      const r = spawnSync("git", args, { cwd: main, encoding: "utf-8" });
      expect(r.status, r.stderr).toBe(0);
    };
    write(main, ".gitignore", "node_modules/\n");
    git("add", ".");
    git("commit", "-qm", "Example");
    git("worktree", "add", "-qb", "feature", tree);
    const other = write(f.root, ".t3-deps-keep/file", "keep");
    const dep = write(tree, "node_modules/pkg/index.js", "export {}");
    const drop = () => f.run(main, "drop", tree);
    expect(f.run(main, "drop", main).status).toBe(1);
    expect(f.run(tree, "drop", tree).status).toBe(1);
    git("worktree", "lock", tree);
    expect(drop().status).toBe(1);
    git("worktree", "unlock", tree);
    const untracked = write(tree, "notes", "keep");
    expect(drop().status).toBe(1);
    expect(existsSync(dep)).toBe(true);
    rmSync(untracked);
    write(tree, "package.json", "{}");
    expect(drop().status).toBe(1);
    git("-C", tree, "restore", "package.json");
    const result = drop();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("in the background");
    expect(existsSync(tree)).toBe(false);
    git("worktree", "add", "-q", tree, "feature");
    await expect
      .poll(() =>
        readdirSync(f.root).filter((name) => name.startsWith(".t3-deps-"))
      )
      .toEqual([".t3-deps-keep"]);
    expect(readFileSync(other, "utf-8")).toBe("keep");
  });
});
