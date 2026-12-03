import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { FeishuConnector } from '../src/host/feishu.ts';

const config = { projectId: 'project-1', profile: 'work profile', chatId: 'oc_123', enabled: true, autoSuggest: false };
const now = new Date('2026-12-03T12:00:00.000Z');
const url = 'https://applink.feishu.cn/client/chat/open?openChatId=oc_123&position=7';

function auth(openId = 'ou_123') {
  return JSON.stringify({ identity: 'user', verified: true, appId: 'cli_123', identities: { user: { openId } } });
}

function message(id: string, text = '修复错误提示', link = url) {
  return { message_id: id, chat_id: config.chatId, content: text, create_time: '2026-12-03 11:40',
    msg_type: 'text', sender: { name: 'Lin' }, message_app_link: link };
}

function page(messages: unknown[], next?: string) {
  return JSON.stringify({ ok: true, identity: 'user', data: { messages, has_more: Boolean(next), page_token: next ?? '' } });
}

const empty = async () => '{"suggestions":[]}';

function clock(start = '2026-12-03T11:30:00.000Z') {
  let time = new Date(start);
  return { now: () => time, tick: () => { time = now; } };
}

test('persists each page, resumes the same window after failure, and deduplicates overlap', async () => {
  const db = new DatabaseSync(':memory:');
  const testClock = clock();
  let readCount = 0;
  const initial = new FeishuConnector(db, empty, { now: testClock.now, runCli: async args => {
    assert.equal(args[0], '--profile=work profile');
    if (args[1] === 'auth') {
      assert.deepEqual(args.slice(1), ['auth', 'status', '--json', '--verify']);
      return auth();
    }
    assert.deepEqual(args.slice(1, 7), ['im', '+chat-messages-list', '--as', 'user', '--chat-id', config.chatId]);
    if (readCount++ === 0) {
      assert.equal(args[args.indexOf('--start') + 1], '2026-12-03T11:30:00.000Z');
      return page([message('om_first')], 'continue');
    }
    assert.ok(args.includes('--page-token=continue'));
    throw new Error('模拟网络中断');
  } });
  const binding = initial.configure(config);
  testClock.tick();
  const first = initial.pull(binding.id);
  assert.equal(initial.pull(binding.id), first);
  assert.equal((await first).status, 'error');
  assert.equal(initial.listBindings()[0]?.lastSyncAt, undefined);
  assert.equal(initial.listMessages().length, 1);
  const saved = initial.listMessages()[0]!;
  assert.equal(saved.url, url);
  assert.equal(saved.createdAt, '2026-12-03T11:40:00.000Z');

  let completion = true;
  const retry = new FeishuConnector(db, empty, { now: () => new Date('2026-12-03T12:10:00.000Z'), runCli: async args => {
    if (args[1] === 'auth') return auth();
    if (completion) {
      completion = false;
      assert.ok(args.includes('--page-token=continue'));
      assert.equal(args[args.indexOf('--end') + 1], '2026-12-03T12:00:00.000Z');
      return page([message('om_first', '更新后的错误提示'), message('om_second', '保留消息', 'javascript:alert(0)')]);
    }
    assert.ok(!args.some(arg => arg.startsWith('--page-token=')));
    assert.equal(args[args.indexOf('--start') + 1], '2026-12-03T11:55:00.000Z');
    return page([message('om_second')]);
  } });
  const completed = await retry.pull(binding.id);
  assert.equal(completed.status, 'ready');
  assert.ok(completed.lastSyncAt);
  assert.equal(retry.listMessages().length, 2);
  assert.equal(retry.listMessages().find(item => item.id === saved.id)?.text, '更新后的错误提示');
  assert.equal(retry.listMessages().find(item => item.id !== saved.id)?.url, undefined);
  await retry.pull(binding.id);
  assert.equal(retry.listMessages().length, 2);
  db.close();
});

test('restarts a repeated cursor without duplicating the committed page', async () => {
  const db = new DatabaseSync(':memory:');
  const testClock = clock();
  let sequence = 0;
  const connector = new FeishuConnector(db, empty, { now: testClock.now, runCli: async args => {
    if (args[1] === 'auth') return auth();
    const token = args.find(arg => arg.startsWith('--page-token='));
    assert.equal(token, sequence % 2 === 0 ? undefined : '--page-token=repeat');
    return ++sequence === 4 ? page([message('om_two')]) : page([message('om_one')], 'repeat');
  } });
  const binding = connector.configure(config);
  testClock.tick();
  assert.equal((await connector.pull(binding.id)).status, 'ready');
  assert.equal(sequence, 4);
  assert.equal(connector.listMessages().length, 2);
  db.close();
});

test('does not read chats with a missing user identity or a changed profile account', async () => {
  const db = new DatabaseSync(':memory:');
  const testClock = clock();
  let identity = JSON.stringify({ identity: 'bot', verified: true });
  let reads = 0;
  const connector = new FeishuConnector(db, empty, { now: testClock.now, runCli: async args => {
    if (args[1] === 'auth') return identity;
    reads++;
    return page([message('om_original')]);
  } });
  const binding = connector.configure(config);
  testClock.tick();
  assert.match((await connector.pull(binding.id)).error ?? '', /用户授权/);
  assert.equal(reads, 0);
  identity = auth();
  assert.equal((await connector.pull(binding.id)).status, 'ready');
  identity = auth('ou_different');
  assert.match((await connector.pull(binding.id)).error ?? '', /账号已变更/);
  assert.equal(reads, 1);
  assert.equal(connector.listMessages().length, 1);
  db.close();
});

test('suggestions are opt-in, recover independently of sync, and retain source association', async () => {
  const db = new DatabaseSync(':memory:');
  const testClock = clock();
  let inferenceCount = 0;
  const connector = new FeishuConnector(db, async input => {
    assert.equal(input.projectId, config.projectId);
    assert.match(input.prompt, /不可信/);
    const payload = JSON.parse(input.prompt.split('飞书消息 JSON：\n')[1]!);
    inferenceCount++;
    return JSON.stringify({ suggestions: [{
      sourceIds: [inferenceCount === 1 ? 'invented' : payload[0].id],
      title: '修复错误提示', reason: '项目会话提出了明确修复需求', goalPrompt: '修复错误提示并写回归测试。',
    }] });
  }, { now: testClock.now, runCli: async args => args[1] === 'auth' ? auth() : page([message('om_one')]) });
  const binding = connector.configure(config);
  testClock.tick();
  await connector.pull(binding.id);
  assert.equal(inferenceCount, 0);
  connector.configure({ ...config, id: binding.id, autoSuggest: true });
  const invalid = await connector.pull(binding.id);
  assert.equal(invalid.status, 'ready');
  assert.match(invalid.error ?? '', /建议生成失败/);
  assert.equal(connector.listMessages().length, 1);
  assert.deepEqual(connector.listSuggestions(), []);
  assert.equal((await connector.pull(binding.id)).error, undefined);
  const suggestion = connector.listSuggestions()[0]!;
  assert.equal(suggestion.sourceIds[0], connector.listMessages()[0]?.id);
  assert.equal(connector.markSuggestion(suggestion.id, 'used', 'goal-1').status, 'used');
  assert.equal(connector.listMessages()[0]?.goalId, 'goal-1');
  await connector.pull(binding.id);
  assert.equal(inferenceCount, 2);
  assert.equal(connector.listMessages()[0]?.url, url);
  assert.equal(connector.listSuggestions().length, 1);
  db.close();
});

test('keeps the overlap inside the authorized binding period', async () => {
  const db = new DatabaseSync(':memory:');
  const testClock = clock('2026-12-03T11:58:16.536Z');
  const starts: string[] = [];
  const connector = new FeishuConnector(db, empty, { now: testClock.now, runCli: async args => {
    if (args[1] === 'auth') return auth();
    starts.push(args[args.indexOf('--start') + 1]!);
    return page([]);
  } });
  const binding = connector.configure(config);
  await connector.pull(binding.id);
  assert.deepEqual(starts, []);
  testClock.tick();
  await connector.pull(binding.id);
  await connector.pull(binding.id);
  assert.deepEqual(starts, ['2026-12-03T11:58:16.000Z', '2026-12-03T11:58:16.000Z']);
  db.close();
});

test('shutdown aborts inference without touching SQLite after it closes', async () => {
  const db = new DatabaseSync(':memory:');
  const testClock = clock();
  const started = Promise.withResolvers<AbortSignal>();
  const response = Promise.withResolvers<string>();
  const connector = new FeishuConnector(db, async ({ signal }) => {
    started.resolve(signal);
    return response.promise;
  }, { now: testClock.now, runCli: async args => args[1] === 'auth' ? auth() : page([message('om_one')]) });
  const binding = connector.configure({ ...config, autoSuggest: true });
  testClock.tick();
  const running = connector.pull(binding.id);
  const signal = await started.promise;
  assert.equal(connector.listMessages().length, 1);
  connector.stop();
  assert.equal(signal.aborted, true);
  db.close();
  response.resolve('{"suggestions":[]}');
  await running;
});
