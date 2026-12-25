const std = @import("std");
const core = @import("../core.zig");
const config = @import("../manifest.zig");
const plugin = @import("../plugin.zig");
const runtime = @import("runtime.zig");
const C = core.Context;
const eq = core.eql;

pub const manifest = @embedFile("workspace.toml");
const marker = ".t3-repos";
const command = "workspace setup";

// Only a missing marker selects single-project mode. Never turn a broken
// workspace list into an implicit install in the current directory.
fn projects(c: *C) !?[]const []const u8 {
    const file = core.cwd().statFile(c.io, marker, .{ .follow_symlinks = false }) catch |err| switch (err) {
        error.FileNotFound => return null,
        else => return c.fail("Cannot inspect .t3-repos: {s}.", .{@errorName(err)}),
    };
    if (file.kind != .file) return c.fail("Expected .t3-repos to be a regular file.", .{});
    var lines = std.mem.splitScalar(u8, try c.read(marker), '\n');
    var names: std.StringArrayHashMapUnmanaged(void) = .empty;
    while (lines.next()) |line| {
        const name = core.trim(line);
        if (name.len == 0) continue;
        if (!config.safeRel(name) or std.mem.indexOfScalar(u8, name, '/') != null)
            return c.fail("List one sibling directory name per line in .t3-repos.", .{});
        if ((try names.getOrPut(c.a, name)).found_existing) return c.fail("Duplicate project in .t3-repos: {s}.", .{name});
    }
    if (names.count() == 0) return c.fail("Add at least one sibling checkout to .t3-repos.", .{});
    return names.keys();
}

// Pass the entire selection to the optional built-in checkout plugin so its
// batch and per-worktree locks cover the same installs as ec checkout setup.
fn viaCheckout(c: *C, roots: []const []const u8) !bool {
    c.repo = c.env.get("EC_REPO") orelse return false;
    const entry = (try config.load(c)).plugin("checkout") orelse return false;
    if (entry.source != null) return false;
    const enabled = try plugin.load(c, entry, false);
    var args: std.ArrayList([]const u8) = .empty;
    try args.append(c.a, "setup");
    for (roots) |root| try args.appendSlice(c.a, &.{ "--path", root });
    if (!try plugin.hook(c, enabled, args.items)) return c.fail("Checkout setup failed. Check the output above.", .{});
    return true;
}

fn install(c: *C, root: []const u8) !void {
    const pkg = try c.readJson(try c.path(&.{ root, "package.json" }));
    const pin = core.string(pkg, "packageManager") orelse return c.fail("Pin a package manager in {s}/package.json.", .{root});
    const at = std.mem.indexOfScalar(u8, pin, '@') orelse return c.fail("Expected a pinned package manager in {s}.", .{root});
    const pm = pin[0..at];
    if (!core.contains(&.{ "pnpm", "bun", "nub" }, pm)) return c.fail("Expected pnpm, bun or nub in {s}.", .{root});
    _ = std.SemanticVersion.parse(std.mem.sliceTo(pin[at + 1 ..], '+')) catch return c.fail("Expected an exact package manager version in {s}.", .{root});
    if (!c.commandExists(pm)) return c.fail("Install {s} before setting up {s}.", .{ pm, root });
    try c.log("Installing dependencies in {s}", .{root});
    if (eq(u8, pm, "nub")) return c.command(&.{ pm, "ci" }, root);
    return c.command(&.{ pm, "install", "--frozen-lockfile" }, root);
}

pub const commands = struct {
    pub fn setup(c: *C, call: runtime.Call) !core.Outcome {
        if (call.options.len > 1) return c.failCode(.usage_error, "Use --project NAME once or --all.", .{});
        const selected = call.option("project");
        var roots: std.ArrayList([]const u8) = .empty;
        if (try projects(c)) |names| {
            if (selected == null and !call.flag("all")) {
                const message = try c.fmt("Nothing installed. Choose a project with ec workspace setup --project NAME or run ec workspace setup --all.\nProjects: {s}", .{try std.mem.join(c.a, ", ", names)});
                return c.resultData(command, message, .{ .projects = names, .installed = &[_][]const u8{} });
            }
            if (selected) |name| if (!core.contains(names, name)) return c.failCode(.usage_error, "Unknown workspace project: {s}.", .{name});
            for (names) |name| {
                if (selected != null and !eq(u8, selected.?, name)) continue;
                try roots.append(c.a, try c.path(&.{ "..", name }));
            }
        } else {
            if (call.options.len != 0) return c.failCode(.usage_error, "Run ec workspace setup without options in a single checkout.", .{});
            try roots.append(c.a, ".");
        }
        for (roots.items) |root| {
            const meta = try c.path(&.{ root, ".git" });
            if (c.isLink(root) or c.isLink(meta) or !c.exists(meta))
                return c.fail("Expected a Git checkout directory at {s}.", .{root});
            const git = try c.capture(&.{ "git", "rev-parse", "--is-inside-work-tree" }, root, 15);
            if (!core.success(git.term) or !eq(u8, core.trim(git.stdout), "true"))
                return c.fail("Invalid Git checkout at {s}.", .{root});
        }
        if (!try viaCheckout(c, roots.items)) {
            for (roots.items) |root| try install(c, root);
        }
        return c.resultData(command, try c.fmt("Installed dependencies in {d} checkout(s).", .{roots.items.len}), .{ .installed = roots.items });
    }
};
