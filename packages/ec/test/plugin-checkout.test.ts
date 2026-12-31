import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import { ec, gitInit, pluginFixture, write } from "./fixture.ts";

const exec = promisify(execFile);
const setup = (...roots: string[]) => [
  "checkout",
  "setup",
  ...roots.flatMap((root) => ["--path", root]),
  "--json",
];

const fixture = () => {
  const f = pluginFixture("[plugins.checkout]\n");
  const main = path.join(f.root, "app");
  const linked = path.join(f.root, "linked tree");
  gitInit(main);
  write(main, "package.json", '{"packageManager":"pnpm@11.25.0"}');
  const git = (...args: string[]) => execFileSync("git", args, { cwd: main });
  git("add", ".");
  git("commit", "-qm", "Example");
  git("worktree", "add", "-q", "--detach", linked);
  return { ...f, linked, main };
};

describe("checkout setup", () => {
  it("queues conflicting installs and lets an unrelated worktree bypass a waiting batch", async () => {
    const f = fixture();
    const started = path.join(f.root, "started");
    const release = path.join(f.root, "release");
    const tools = f.fake(
      "pnpm",
      `
      const fs = require("node:fs");
      fs.appendFileSync(${JSON.stringify(started)}, process.env.RUN + "\\n");
      if (process.env.RUN === "first") {
        const wait = setInterval(() => {
          if (fs.existsSync(${JSON.stringify(release)})) clearInterval(wait);
        }, 10);
        setTimeout(() => process.exit(1), 10000).unref();
      }
    `
    );
    const start = (name: string, ...roots: string[]) => {
      const run = exec(ec, setup(...roots), {
        cwd: f.main,
        env: { ...f.env, ...tools, RUN: name },
        timeout: 12_000,
      });
      let stderr = "";
      run.child.stderr?.on("data", (data) => {
        stderr += data;
      });
      return { output: () => stderr, run };
    };

    const first = start("first", f.main, f.linked);
    await expect.poll(() => existsSync(started), { timeout: 5000 }).toBe(true);
    const same = start("same");
    const batch = start("batch", f.linked, f.main);
    try {
      await expect
        .poll(same.output, { timeout: 5000 })
        .toContain("t3-setup.lock");
      await expect
        .poll(batch.output, { timeout: 5000 })
        .toContain("install.lock");
      const other = await start("other", f.linked).run;
      expect(JSON.parse(other.stdout).data.checkouts).toEqual([f.linked]);
      expect(readFileSync(started, "utf-8")).toBe("first\nother\n");
    } finally {
      write(f.root, "release", "done");
      await Promise.all([first.run, same.run, batch.run]);
    }
    expect(
      readFileSync(started, "utf-8").trim().split("\n").toSorted()
    ).toEqual(["batch", "batch", "first", "first", "other", "same"]);
  });

  it("releases locks on failure and rejects an invalid pin before starting npx", () => {
    const f = fixture();
    const failed = f.run(
      setup(f.main, f.linked),
      f.record("pnpm", "process.exit(1)")
    );
    expect(failed.status).toBe(1);
    expect(f.takeCalls()).toBe("pnpm install --frozen-lockfile\n");
    const retry = f.run(setup(f.main, f.linked), f.record("pnpm"));
    expect(retry.status, retry.stderr).toBe(0);
    expect(f.takeCalls()).toBe("pnpm install --frozen-lockfile\n".repeat(2));
    write(f.main, "package.json", '{"packageManager":"bun@latest"}');
    const invalid = f.run(setup(f.main), f.record("npx"));
    expect(invalid.status).toBe(1);
    expect(f.takeCalls()).toBe("");
  });

  it("runs pinned installers in the requested order without a shell", () => {
    const f = fixture();
    write(f.main, "package.json", '{"packageManager":"bun@1.3.11"}');
    write(f.linked, "package.json", '{"packageManager":"nub@1.0.0"}');
    const result = f.run(setup(f.main, f.linked), f.record("npx"));
    expect(result.status, result.stderr).toBe(0);
    expect(f.takeCalls()).toBe(
      "npx --yes --package=bun@1.3.11 bun install --frozen-lockfile\n" +
        "npx --yes --package=@nubjs/nub@1.0.0 nub ci\n"
    );
  });
});
