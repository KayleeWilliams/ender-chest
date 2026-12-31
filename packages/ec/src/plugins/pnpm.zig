const std = @import("std");
const core = @import("../core.zig");
const paths = @import("../paths.zig");
const runtime = @import("runtime.zig");

pub const manifest = @embedFile("pnpm.toml");
const launcher = @embedFile("pnpm-launcher.py");
const marker = "#!/usr/bin/env python3\n# Ender Chest pnpm launcher\n";

pub const commands = struct {
    pub fn install(c: *core.Context, _: runtime.Call) !core.Outcome {
        const dest = try paths.inHome(c, ".local/bin/pnpm");
        const found = c.resolveCommand("pnpm") catch |err| switch (err) {
            error.FileNotFound => null,
            else => return err,
        };
        if (found) |path| {
            if (!core.eql(u8, path, dest)) return keep(c, path);
        }
        if (c.isLink(dest)) return keep(c, dest);
        if (c.exists(dest)) {
            const contents = c.read(dest) catch return keep(c, dest);
            if (!std.mem.startsWith(u8, contents, marker)) return keep(c, dest);
        }
        try c.write(dest, launcher, 0o755);
        return c.resultData("pnpm install", try c.fmt("Installed {s}. Run pnpm directly in your project.", .{dest}), .{ .path = dest, .managed = true });
    }
};

fn keep(c: *core.Context, path: []const u8) !core.Outcome {
    return c.resultData("pnpm install", try c.fmt("Keeping the existing pnpm at {s}.", .{path}), .{ .path = path, .managed = false });
}
