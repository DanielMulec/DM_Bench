// Probe extension: ask the driving program before every bash call.
export default function (pi: any) {
  pi.on("tool_call", async (event: any, ctx: any) => {
    if (event.toolName !== "bash") return;
    const allowed = await ctx.ui.confirm("Allow bash?", event.input.command);
    if (!allowed) return { block: true, reason: "Denied by the user" };
  });
}
