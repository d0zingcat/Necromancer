import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CodexDriver } from "../src/host/driver.js";

test("Codex App Server stdio routes tools, approvals, steering and completed turn reconciliation", async () => {
  const driver = new CodexDriver({
    binary: process.execPath,
    args: [fileURLToPath(new URL("./fixtures/codex-app-server.mjs", import.meta.url))],
    rpcTimeoutMs: 2_000,
  });
  try {
    let startCount = 0;
    let output = "";
    const activity: string[] = [];
    const run = await driver.run({
      cwd: process.cwd(), mode: "workspace-write", prompt: "Run the fixture",
      onStarted(threadId, turnId) {
        assert.equal(threadId, "thread-1");
        assert.equal(turnId, "turn-1");
        startCount++;
      },
      onTool(method, args, identity) {
        assert.equal(method, "send_message");
        assert.equal(identity.callId, "call-1");
        assert.deepEqual(args, { to: "lead", text: "handoff" });
        return { accepted: true };
      },
      onEvent(event) {
        if (event.type === "output") output += event.text;
        if (event.type === "activity") activity.push(event.text);
        if (event.approval) {
          assert.equal(event.approval.summary, "git status");
          void driver.approval(event.approval.id, true);
          void driver.steer("thread-1", "turn-1", "Check the case");
        }
      },
    });
    assert.equal(startCount, 1);
    assert.equal(output, "Working");
    assert.deepEqual(activity, ["运行命令", "团队协作"]);
    assert.equal(run.status, "completed");
    assert.equal(run.text, "Delivered final answer");
    assert.equal((await driver.reconcile(run.threadId, run.turnId))?.text, "Persisted answer");
    assert.equal(await driver.reconcile(run.threadId, "unknown"), undefined);
  } finally {
    driver.close();
  }
});
