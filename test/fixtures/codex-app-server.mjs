import assert from "node:assert/strict";
import { createInterface } from "node:readline";
const input = createInterface({ input: process.stdin });
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const reply = (id, result = {}) => send({ id, result });
const complete = (text) => send({
  method: "turn/completed",
  params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed", items: [{ type: "agentMessage", phase: "final_answer", text }] } },
});
let approval = false;
let steered = false;
let tool = false;
function maybeComplete() {
  if (approval && steered && tool) complete("Delivered final answer");
}
input.on("line", (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (id === "approval") {
    assert.equal(result.decision, "accept");
    approval = true;
    maybeComplete();
    return;
  }
  if (id === "tool") {
    assert.equal(result.success, true);
    assert.deepEqual(JSON.parse(result.contentItems[0].text), { accepted: true });
    tool = true;
    maybeComplete();
    return;
  }
  switch (method) {
    case "initialize":
      assert.equal(params.capabilities.experimentalApi, true);
      reply(id);
      break;
    case "initialized":
      break;
    case "thread/start":
      assert.deepEqual(params.dynamicTools.map((tool) => [tool.type, tool.name]), [["function", "read_mailbox"], ["function", "send_message"]]);
      reply(id, { thread: { id: "thread-1" } });
      break;
    case "turn/start":
      assert.equal(params.cwd, process.cwd());
      assert.equal(params.sandboxPolicy.networkAccess, false);
      assert.deepEqual(params.sandboxPolicy.writableRoots, [process.cwd()]);
      reply(id, { turn: { id: "turn-1", status: "inProgress" } });
      send({ method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } });
      for (const type of ["commandExecution", "collabAgentToolCall"]) {
        send({ method: "item/started", params: { threadId: "thread-1", turnId: "turn-1", item: { type } } });
      }
      send({ method: "item/agentMessage/delta", params: { threadId: "thread-1", turnId: "turn-1", delta: "Working" } });
      send({ id: "tool", method: "item/tool/call", params: { threadId: "thread-1", turnId: "turn-1", callId: "call-1", tool: "send_message", arguments: { to: "lead", text: "handoff" } } });
      send({ id: "approval", method: "item/commandExecution/requestApproval", params: { threadId: "thread-1", turnId: "turn-1", command: "git status" } });
      break;
    case "turn/steer":
      assert.equal(params.expectedTurnId, "turn-1");
      assert.equal(params.input[0].text, "Check the case");
      steered = true;
      reply(id);
      maybeComplete();
      break;
    case "thread/read":
      reply(id, { thread: { id: "thread-1", turns: [{ id: "turn-1", status: "completed", items: [{ type: "agentMessage", text: "Persisted answer" }] }] } });
      break;
    default:
      assert.fail(`Unexpected RPC ${method}`);
  }
});
