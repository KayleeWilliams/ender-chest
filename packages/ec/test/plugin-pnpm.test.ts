import { execFile, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import { filePermissions, pluginFixture, write } from "./fixture.ts";

const exec = promisify(execFile);
const plugin = () => {
  const f = pluginFixture("[plugins.pnpm]\n");
  const bin = path.join(f.home, ".local/bin/pnpm");
  const environment = { PATH: path.join(f.home, "bin") };
  const install = () => f.run(["pnpm", "install", "--json"], environment);
  return { ...f, bin, install };
};

describe("pnpm launcher", () => {
  it("installs during sync and refreshes only its own launcher", () => {
    const f = plugin();
    write(f.repo, "agents/shared/AGENTS.md", "# Shared\n");
    const sync = f.run(["sync", "--skip-packages"], f.fake("other", ""));
    expect(sync.status, sync.stderr).toBe(0);
    expect(filePermissions(f.bin)).toBe(0o755);
    const launcher = readFileSync(f.bin, "utf-8");
    writeFileSync(
      f.bin,
      `${launcher.split("\n").slice(0, 2).join("\n")}\n# earlier version\n`
    );
    expect(f.install().status).toBe(0);
    expect(readFileSync(f.bin, "utf-8")).toBe(launcher);
    writeFileSync(f.bin, "another package manager");
    expect(JSON.parse(f.install().stdout).data.managed).toBe(false);
    expect(readFileSync(f.bin, "utf-8")).toBe("another package manager");
  });

  it("keeps a pnpm elsewhere on PATH and never replaces a dangling symlink", () => {
    const f = plugin();
    f.fake("pnpm", "");
    expect(JSON.parse(f.install().stdout).data.managed).toBe(false);
    expect(existsSync(f.bin)).toBe(false);
    mkdirSync(path.dirname(f.bin), { recursive: true });
    symlinkSync("missing", f.bin);
    const result = f.run(["pnpm", "install", "--json"], { PATH: "/bin" });
    expect(JSON.parse(result.stdout).data.managed).toBe(false);
    expect(existsSync(f.bin)).toBe(false);
  });

  it("shares one download across eight starts, uses the nearest pin and forwards arguments", async () => {
    const f = plugin();
    expect(f.install().status).toBe(0);
    const env = {
      ...f.env,
      ...f.record(
        "npm",
        `
        const path = require("node:path"), fs = require("node:fs");
        const target = path.join(a[a.indexOf("--prefix") + 1], "node_modules/.bin/pnpm");
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, '#!${process.execPath}\\nconsole.log(JSON.stringify(process.argv.slice(2)));process.exit(process.env.EXIT || 0)', { mode: 0o755 });
      `
      ),
    };
    const cwd = path.join(f.root, "project", "child");
    mkdirSync(cwd, { recursive: true });
    write(f.root, "package.json", '{"packageManager":"pnpm@8.0.0"}');
    write(
      f.root,
      "project/package.json",
      '{"packageManager":"pnpm@10.33.2+sha512.abcd"}'
    );
    write(cwd, "package.json", '{"name":"child"}');
    const args = ["run", "two words", "*"];
    const starts = await Promise.all(
      Array.from({ length: 8 }, () => exec(f.bin, args, { cwd, env }))
    );
    for (const r of starts) {
      expect(JSON.parse(r.stdout)).toEqual(args);
    }
    const calls = f.takeCalls().trim().split("\n");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("pnpm@10.33.2");
    expect(
      spawnSync(f.bin, args, { cwd, env: { ...env, EXIT: "17" } }).status
    ).toBe(17);
    expect(f.takeCalls()).toBe("");
  });

  it("defaults to 11.25.0 and retries failed downloads without publishing a partial install", () => {
    const f = plugin();
    expect(f.install().status).toBe(0);
    const env = { ...f.env, ...f.record("npm", "process.exit(9)") };
    for (let i = 0; i < 2; i += 1) {
      expect(spawnSync(f.bin, [], { cwd: f.home, env }).status).toBe(9);
      expect(f.takeCalls()).toContain("pnpm@11.25.0");
      expect(
        existsSync(path.join(f.home, ".local/share/pnpm-versions/11.25.0"))
      ).toBe(false);
    }
    write(f.home, "package.json", '{"packageManager":"pnpm@../unknown"}');
    expect(spawnSync(f.bin, [], { cwd: f.home, env }).status).toBe(1);
    expect(f.takeCalls()).toBe("");
  });
});
