const core = @import("../core.zig");
const runtime = @import("runtime.zig");

pub const manifest = @embedFile("worktree.toml");
const helper = @embedFile("worktree-drop.py");

pub const commands = struct {
    pub fn drop(c: *core.Context, call: runtime.Call) !core.Outcome {
        if (call.options.len == 0) return c.failCode(.usage_error, "Name a linked worktree with --path DIR.", .{});
        if (!c.commandExists("python3")) return c.fail("ec worktree drop needs Python 3.", .{});
        const removed = try c.a.alloc([]const u8, call.options.len);
        for (call.options, 0..) |opt, i| {
            const path = opt.value.?;
            const r = try c.capture(&.{ "python3", "-I", "-c", helper, path }, null, 600);
            if (!core.success(r.term)) {
                const message = try c.fmt("Could not remove {s}: {s}", .{ path, core.trim(r.stderr) });
                return c.failedData("worktree drop", .operation_failed, message, .{ .removed = removed[0..i] });
            }
            try c.forward(r);
            removed[i] = path;
            try c.log("Released {s}.", .{path});
        }
        return c.resultData("worktree drop", "Worktrees released. Disk space returns as cleanup finishes.", .{ .removed = removed });
    }
};
