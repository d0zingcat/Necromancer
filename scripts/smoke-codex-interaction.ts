import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexDriver } from "../src/host/driver.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "necromancer-codex-interaction-")));
const cwd = mkdtempSync(join(root, "cwd-"));
const target = join(root, "NECROMANCER_APPROVAL_OK");
const driver = new CodexDriver({ rpcTimeoutMs: 15_000 });
const deadline = setTimeout(() => {
  console.error("A live interaction did not finish within 90 seconds.");
  process.exitCode = 1;
  driver.close();
}, 90_000);

try {
  let ownTurn: { threadId: string; turnId: string } | undefined;
  let steered = false;
  const steerResult = await driver.run({
    cwd,
    mode: "read-only",
    prompt: "Synthetic integration check. First call read_mailbox exactly once. Wait for it. When a later user instruction arrives, use that instruction as the final answer. Do not read or write files.",
    onStarted(threadId, turnId) { ownTurn = { threadId, turnId }; },
    async onTool(name, _args, identity) {
      assert.equal(name, "read_mailbox");
      assert.equal(identity.turnId, ownTurn?.turnId);
      await driver.steer(identity.threadId, identity.turnId, "Replace the original answer. Respond with only NECROMANCER_STEER_OK.");
      steered = true;
      return { ready: true };
    },
  });
  assert.equal(steerResult.status, "completed", steerResult.error);
  assert.ok(steered && steerResult.text.includes("NECROMANCER_STEER_OK"), steerResult.text);
  console.log("Verified live turn steering.");

  let approved = false;
  const approvalResult = await driver.run({
    cwd,
    mode: "workspace-write",
    prompt: [
      "This is a native approval UI integration check, using synthetic data only.",
      `Call exec_command with the exact command /usr/bin/touch ${target} and sandbox_permissions "require_escalated".`,
      "Set justification to \"May the integration check create its empty synthetic receipt?\".",
      "The sibling test path is outside your current working directory. Do not use any other tool. Respond only if the command was successfully executed.",
    ].join(" "),
    onEvent(event) {
      if (!event.approval) return;
      approved = event.approval.summary.includes("/usr/bin/touch") && event.approval.summary.includes(target);
      void driver.approval(event.approval.id, approved);
    },
  });
  assert.equal(approvalResult.status, "completed", approvalResult.error);
  assert.ok(approved && existsSync(target), approvalResult.text);
  console.log("Verified live native command approval and continuation.");
} finally {
  clearTimeout(deadline);
  driver.close();
  rmSync(root, { recursive: true, force: true });
}
