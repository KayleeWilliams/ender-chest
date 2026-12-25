const std = @import("std");
const core = @import("../core.zig");
const paths = @import("../paths.zig");
const runtime = @import("runtime.zig");
const C = core.Context;

pub const manifest = @embedFile("checkout.toml");

// Hold the descriptor until the installer exits. Never unlink a lock file while
// other callers could already be waiting on the same inode.
fn hold(c: *C, path: []const u8) !std.Io.File {
    const file = try std.Io.Dir.cwd().createFile(c.io, path, .{ .truncate = false, .permissions = .fromMode(0o600) });
    errdefer file.close(c.io);
    if (!try file.tryLock(c.io, .exclusive)) {
        try c.log("Waiting for another setup at {s}", .{path});
        try file.lock(c.io, .exclusive);
    }
    return file;
}

fn install(c: *C, root: []const u8) !void {
    if (!c.exists(try c.path(&.{ root, ".git" }))) return c.fail("Expected a Git checkout root at {s}.", .{root});
    const r = try c.capture(&.{ "git", "rev-parse", "--absolute-git-dir" }, root, 15);
    if (!core.success(r.term)) return c.fail("Cannot find the Git directory for {s}.", .{root});
    const meta = std.mem.trimEnd(u8, r.stdout, "\n");
    if (!std.fs.path.isAbsolute(meta)) return c.fail("Invalid Git directory for {s}.", .{root});
    const lock = try hold(c, try c.path(&.{ meta, "t3-setup.lock" }));
    defer lock.close(c.io);

    const pkg = try c.readJson(try c.path(&.{ root, "package.json" }));
    const pin = core.string(pkg, "packageManager") orelse return c.fail("Pin a package manager in {s}/package.json.", .{root});
    const at = std.mem.indexOfScalar(u8, pin, '@') orelse return c.fail("Expected a pinned package manager in {s}.", .{root});
    const pm = pin[0..at];
    if (!core.contains(&.{ "pnpm", "bun", "nub" }, pm)) return c.fail("Expected pnpm, bun or nub in {s}.", .{root});
    const version = std.mem.sliceTo(pin[at + 1 ..], '+');
    _ = std.SemanticVersion.parse(version) catch return c.fail("Expected an exact package manager version in {s}.", .{root});
    try c.log("Installing dependencies in {s}", .{root});
    if (core.eql(u8, pm, "pnpm") and c.commandExists("pnpm")) return c.command(&.{ "pnpm", "install", "--frozen-lockfile" }, root);

    const nub = core.eql(u8, pm, "nub");
    const spec = try c.fmt("--package={s}{s}@{s}", .{ if (nub) "@nubjs/" else "", pm, version });
    if (nub) return c.command(&.{ "npx", "--yes", spec, pm, "ci" }, root);
    return c.command(&.{ "npx", "--yes", spec, pm, "install", "--frozen-lockfile" }, root);
}

pub const commands = struct {
    pub fn setup(c: *C, call: runtime.Call) !core.Outcome {
        var roots: std.ArrayList([]const u8) = .empty;
        for (call.options) |option| try roots.append(c.a, option.value.?);
        if (roots.items.len == 0) try roots.append(c.a, ".");
        // A single install never takes the machine-wide batch lock.
        if (roots.items.len > 1) {
            try c.mkdir(try paths.inHome(c, paths.state_dir));
        }
        const queue = if (roots.items.len > 1) try hold(c, try paths.inHome(c, paths.state_dir ++ "/install.lock")) else null;
        defer if (queue) |file| file.close(c.io);
        for (roots.items) |root| try install(c, root);
        return c.resultData("checkout setup", try c.fmt("Installed dependencies in {d} checkout(s).", .{roots.items.len}), .{ .checkouts = roots.items });
    }
};
