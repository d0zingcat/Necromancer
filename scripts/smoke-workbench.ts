import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { HostService } from "../src/host/service.js";
import type { Goal, Project } from "../src/shared/contracts.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "necromancer-workbench-test-")));
const repo = join(root, "repo");
mkdirSync(repo);
const git = (...args: string[]) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8" }).trim();
git("init", "-q");
writeFileSync(join(repo, "README.md"), "# Synthetic workbench fixture\n");
git("add", "README.md");
git("-c", "user.name=Necromancer Test", "-c", "user.email=fixture@example.test", "commit", "-m", "fixture");
const base = git("rev-parse", "HEAD");
writeFileSync(join(repo, "README.md"), "# User working copy changes\n");

const host = new HostService(join(root, "data"));
const restore = host.subscribe((event) => {
  if (["plan.ready", "plan.approved", "task.integrated", "goal.delivered"].includes(event.kind)) console.log(event.kind);
});
try {
  await host.initialize();
  const project = await host.command({
    type: "project.add", path: repo, verification: "git diff --check && test -f README.md",
  }) as Project;
  const created = await host.command({
    type: "goal.create", projectId: project.id,
    prompt: "在这个合成仓库创建 greet.txt，内容精确为 hello necromancer 加一个换行。只用一个编码子任务，只改这个文件。最后独立审阅。",
  }) as Goal;
  const deadline = Date.now() + 180_000;
  const wait = async (predicate: (goal: Goal) => boolean) => {
    while (Date.now() < deadline) {
      const current = host.snapshot().goals.find((goal) => goal.id === created.id)!;
      if (current.status === "blocked") {
        const errors = host.snapshot().tasks.filter((task) => task.goalId === current.id).map((task) => task.error).filter(Boolean);
        throw new Error([current.error, ...errors].filter(Boolean).join("\n"));
      }
      if (predicate(current)) return current;
      for (const approval of host.snapshot().approvals) {
        await host.command({ type: "approval.resolve", id: approval.id, allow: false });
      }
      await sleep(300);
    }
    throw new Error("The real workbench smoke test timed out.");
  };
  const pending = await wait((goal) => goal.status === "awaiting_approval");
  assert.equal(git("branch", "--list", "necromancer/*"), "");
  assert.ok(pending.plan);
  assert.equal(pending.plan.verification, project.verification);
  await host.command({ type: "goal.approve", goalId: created.id, version: pending.plan.version });
  const complete = await wait((goal) => goal.status === "delivered");
  assert.ok(complete.branch);
  assert.equal(git("show", `${complete.branch}:greet.txt`), "hello necromancer");
  assert.equal(git("rev-parse", "HEAD"), base);
  assert.equal(readFileSync(join(repo, "README.md"), "utf8"), "# User working copy changes\n");
  const delivery = await host.command({ type: "goal.delivery", goalId: complete.id });
  assert.equal((delivery as { verification: { status: string } }).verification.status, "passed");
  console.log("Verified real Codex plan, approval, worktree, tests, review and local candidate delivery.");
} finally {
  restore();
  await host.shutdown();
  rmSync(root, { recursive: true, force: true });
}
