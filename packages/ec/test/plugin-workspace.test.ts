import { spawnSync } from "node:child_process";
import { rmSync, symlinkSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { ec, gitInit, pluginFixture, write } from "./fixture.ts";

const fixture = () => {
  const f = pluginFixture("[plugins.workspace]\n");
  const checkout = (name: string) => {
    const root = path.join(f.root, name);
    gitInit(root);
    write(root, "package.json", '{"packageManager":"pnpm@11.25.0"}');
    return root;
  };
  // Even a workspace that has its own package.json should install nothing.
  const group = checkout("group");
  const web = checkout("web app");
  const api = checkout("api");
  const list = write(group, ".t3-repos", "web app\r\napi\r\n");
  const tools = f.record(
    "pnpm",
    'console.log("ran in " + require("node:path").basename(process.cwd()))'
  );
  const setup = (cwd: string, ...args: string[]) =>
    spawnSync(ec, ["workspace", "setup", ...args, "--json"], {
      cwd,
      encoding: "utf-8",
      env: { ...f.env, ...tools },
      timeout: 10_000,
    });
  return { ...f, api, group, list, setup, web };
};

const install = "pnpm install --frozen-lockfile\n";

describe("workspace setup", () => {
  it("lists projects and explains both choices without starting any installs", () => {
    const f = fixture();
    const r = f.setup(f.group);
    expect(r.status, r.stderr).toBe(0);
    const result = JSON.parse(r.stdout);
    expect(result.data).toEqual({
      installed: [],
      projects: ["web app", "api"],
    });
    expect(result.message).toContain("--project NAME");
    expect(result.message).toContain("--all");
    expect(f.takeCalls()).toBe("");
  });

  it("installs just the named project, even when another checkout is absent", () => {
    const f = fixture();
    write(f.group, ".t3-repos", "missing\nweb app\n");
    const r = f.setup(f.group, "--project", "web app");
    expect(r.status, r.stdout).toBe(0);
    expect(JSON.parse(r.stdout).data.installed).toEqual(["../web app"]);
    expect(r.stderr).toContain("ran in web app");
    expect(f.takeCalls()).toBe(install);
  });

  it("installs all projects in file order only when explicitly requested", () => {
    const f = fixture();
    const r = f.setup(f.group, "--all");
    expect(r.status, r.stdout).toBe(0);
    expect(JSON.parse(r.stdout).data.installed).toEqual([
      "../web app",
      "../api",
    ]);
    expect(r.stderr).toMatch(/ran in web app.*ran in api/su);
    expect(f.takeCalls()).toBe(install.repeat(2));
  });

  it("installs the current checkout outside a group and rejects workspace selectors", () => {
    const f = fixture();
    const r = f.setup(f.web);
    expect(r.status, r.stdout).toBe(0);
    expect(JSON.parse(r.stdout).data.installed).toEqual(["."]);
    expect(r.stderr).toContain("ran in web app");
    expect(f.setup(f.web, "--all").status).toBe(2);
    expect(f.setup(f.web, "--project", "api").status).toBe(2);
    expect(f.takeCalls()).toBe(install);
  });

  it("rejects unknown projects, path traversal and multiple selectors before setup", () => {
    const f = fixture();
    for (const args of [
      ["--project", "unknown"],
      ["--project", "../api"],
      ["--project", "api", "--all"],
      ["--project", "api", "--project", "web app"],
    ]) {
      expect(f.setup(f.group, ...args).status).toBe(2);
    }
    expect(f.takeCalls()).toBe("");
  });

  it("never treats an invalid or symlinked list as a single project", () => {
    const f = fixture();
    for (const list of [
      "",
      "api\napi",
      "..",
      "../api",
      "api/sub",
      "/absolute",
    ]) {
      write(f.group, ".t3-repos", list);
      expect(f.setup(f.group).status).toBe(1);
      expect(f.setup(f.group, "--all").status).toBe(1);
    }
    rmSync(f.list);
    symlinkSync(path.join(f.group, "missing"), f.list);
    expect(f.setup(f.group).status).toBe(1);
    expect(f.takeCalls()).toBe("");
  });

  it("checks every selected path before a batch and refuses symlinked checkouts", () => {
    const f = fixture();
    write(f.group, ".t3-repos", "api\nlink\n");
    expect(f.setup(f.group, "--all").status).toBe(1);
    symlinkSync(f.web, path.join(f.root, "link"));
    expect(f.setup(f.group, "--all").status).toBe(1);
    expect(f.takeCalls()).toBe("");
  });

  it("rejects unpinned managers and stops when an install fails", () => {
    const f = fixture();
    write(f.api, "package.json", '{"packageManager":"pnpm@latest"}');
    expect(f.setup(f.group, "--project=api").status).toBe(1);
    expect(f.takeCalls()).toBe("");
    f.record("pnpm", "process.exit(1)");
    expect(f.setup(f.group, "--all").status).toBe(1);
    expect(f.takeCalls()).toBe(install);
  });

  it("uses frozen Bun installs and nub ci for those projects", () => {
    const f = fixture();
    write(f.web, "package.json", '{"packageManager":"bun@1.3.11"}');
    write(f.api, "package.json", '{"packageManager":"nub@1.0.0"}');
    f.record("bun");
    f.record("nub");
    const r = f.setup(f.group, "--all");
    expect(r.status, r.stdout).toBe(0);
    expect(f.takeCalls()).toBe("bun install --frozen-lockfile\nnub ci\n");
  });
});
