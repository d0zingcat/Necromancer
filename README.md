# Necromancer

在 Mac 上把一个代码目标交给 Codex 团队，批准任务计划，查看执行证据，并审阅本地候选分支。

## 使用

1. 将解压出的 **Necromancer.app** 拖到“应用程序”，或直接打开。当前本地构建使用临时签名，面向 Apple Silicon Mac。
2. 确认本机的 `codex login status` 显示已登录。在工作台添加一个已有提交的 Git 仓库。如果刚运行 `git init`，请先创建首个提交再添加仓库，因为 Necromancer 会以该提交为起点创建独立工作区。可设置项目自己的验证命令，例如 `npm test`。
3. 输入编码目标，查看计划和验证命令，再批准开工。任务详情可以直接联系执行 Agent。交付页展示 `necromancer/<目标 ID>`、Diff、审阅结论和测试记录。

关闭窗口时，菜单栏里的 Necromancer 继续运行。使用菜单栏中的「退出 Necromancer」停止宿主。状态保存在 macOS 应用数据目录，待恢复的任务会保留开发现场。验证命令由你配置，在候选 worktree 内以你的本机账户运行。

## 飞书

先在本机安装官方 [lark-cli](https://github.com/larksuite/cli)，并为所用 profile 完成对目标群聊的用户只读授权。在工作台的收件箱绑定项目、profile 和群聊 ID。绑定后的群聊主时间线可定时拉取，也可手动刷新。启用需求建议后，所采集的消息文本会发送至当前 Codex 模型生成建议。每条建议保留来源，批准后才进入编码流程。话题旧楼的新回复由飞书 CLI 的会话查询能力决定，当前只采集主时间线。

## 构建与检查

需要 Node.js 22.16+。

```sh
npm ci
npm run dev
npm run typecheck
npm test
npm run package:mac
```

Mac 应用包和 ZIP 输出到 `release/`。本机构建采用 ad-hoc 签名。跨机器公开分发可用 Developer ID 签名和 Apple 公证。

已登录 Codex 时，可用 `node --import tsx scripts/smoke-codex.ts` 验证真实动态工具与会话恢复，再运行 `node --import tsx scripts/smoke-codex-interaction.ts` 验证纠偏和审批。这两项只处理合成数据。
