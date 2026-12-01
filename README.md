# Agent Autoloop Desktop

基于开源项目 [KKKKhazix/agent-autoloop](https://github.com/KKKKhazix/agent-autoloop) 开发的本地可视化桌面客户端（Electron），直接对接本机 `agent-autoloop` 内核的 HTTP API 与 SSE 实时事件流。

## 功能特性

- **总览看板**：实时展示待拍板数、运行中/排队/重试任务、今日与近 7 天 Token/费用统计、Agent 与通知通道在线状态、正在运行的任务（支持一键停止）与定时复查。
- **待拍板决策**：直接在桌面端点击选项回答（高亮推荐项）、附加补充文字或直接结案，并查看最近已处理卡片。
- **规则管理**：支持一键立即运行、暂停（可填原因和自动恢复时间）、恢复、补跑暂停期间跳过的事件；支持可视化新建/编辑规则与原始 `rules.json` 编辑（保存前自动调用 `agent-autoloop check` 校验）。
- **轮次历史 & Why 时间线**：支持按规则筛选和分页加载，点击任意轮次可拉出完整时间线抽屉（`/v1/runs/:id/why`）与原始事实 JSON。
- **Agent / 通道 / 插件配置**：可视化管理本机 Agent（支持 Claude Code、Codex 与自定义命令行 Agent）、事件来源、查看内置插件列表并一键运行 `agent-autoloop doctor` 诊断。
- **系统托盘与独立拍板弹窗**：关闭主窗口最小化到托盘常驻后台；通过 `/v1/stream` SSE 实时监听，有新待拍板卡片时托盘图标亮起橙色角标，发送系统通知并自动在右下角弹出置顶拍板窗口。

## 前置要求

1. 本机已安装并运行 [agent-autoloop](https://github.com/KKKKhazix/agent-autoloop)（Node.js 24+）。
2. `~/.agent-autoloop/config.json` 与 `~/.agent-autoloop/rules.json` 已初始化。

## 运行方式

```bash
npm install
npm start
```

Windows 下也可以直接双击 `启动桌面端.bat`。

## License

MIT
