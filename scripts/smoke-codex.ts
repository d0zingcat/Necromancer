import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexDriver } from "../src/host/driver.js";

const cwd = mkdtempSync(join(tmpdir(), "necromancer-codex-test-"));
const deadline = setTimeout(() => {
  console.error("A live Codex turn did not finish within 90 seconds.");
  process.exitCode = 1;
  driver.close();
}, 90_000);
let driver = new CodexDriver({ rpcTimeoutMs: 15_000 });
try {
  await driver.connect();
  console.log("Connected to the local Codex App Server.");
  let mailCalls = 0;
  const result = await driver.run({
    cwd,
    mode: "read-only",
    prompt: "This is a local application integration check with synthetic data. Call read_mailbox once. Return the value of its marker field, with no other words. Do not run any commands or read files.",
    onTool(name) {
      assert.equal(name, "read_mailbox");
      mailCalls++;
      return { marker: "NECROMANCER_MAIL_OK" };
    },
  });
  assert.equal(result.status, "completed", result.error ?? result.text);
  assert.equal(mailCalls, 1, "The provider must call the dynamic mailbox tool.");
  assert.ok(result.text.includes("NECROMANCER_MAIL_OK"), result.text);
  driver.close();

  driver = new CodexDriver({ rpcTimeoutMs: 15_000 });
  const previous = await driver.reconcile(result.threadId, result.turnId);
  assert.equal(previous?.status, "completed");
  const resumed = await driver.run({
    threadId: result.threadId,
    cwd,
    mode: "read-only",
    prompt: "This is a session recovery check. Respond only with NECROMANCER_RESUME_OK. Do not use tools.",
  });
  assert.equal(resumed.threadId, result.threadId);
  assert.notEqual(resumed.turnId, result.turnId);
  assert.equal(resumed.status, "completed", resumed.error);
  assert.ok(resumed.text.includes("NECROMANCER_RESUME_OK"), resumed.text);
  console.log("Verified dynamic mailbox tool, completed turn reconciliation and thread resume.");
} finally {
  clearTimeout(deadline);
  driver.close();
  rmSync(cwd, { recursive: true, force: true });
}
