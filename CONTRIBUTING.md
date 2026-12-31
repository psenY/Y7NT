# 贡献指南（Contributing）

感谢关注并参与 **Y7NT**（官方仓库：`psenY/Y7NT`）的开发！

## 合规与工程红线

提交代码或 PR 前，请确认严格遵守以下规则：

1. **MIT 协议与零污染**：本仓库采用 MIT 协议，严禁引入 GPL / LGPL / AGPL 代码或依赖。
2. **零外部运行时依赖**：`packages/*` 下所有 `@y7nt/*` 包只能依赖 Node.js 22+ 标准库或工作区内 `@y7nt/*` 包，严禁添加第三方运行时依赖。
3. **零专有二进制与补丁**：严禁提交 `.dll`、`.exe`、`.node`、`.so`、`.dylib`、`.asar` 或任何 `QQNT.dll` / `WINMM.dll` 代理补丁与协议绕过实现。
4. **文档与文案规范**：面向用户的文档与提示优先使用中文；涉及仓库归属时统一使用「官方仓库」或「官方插件仓库」。

## 开发环境

- Node.js `>= 22.0.0`（CI 覆盖 Node 22 与 24，Ubuntu 与 Windows）
- 克隆仓库后安装开发依赖：

```bash
npm ci
```

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm run typecheck` | 全工作区 TypeScript 类型检查 |
| `npm run build` | 构建所有 7 个 `@y7nt/*` 工作区包 |
| `npm test` | 运行全量单元测试 |
| `npm run test:examples` | 验证示例插件 |
| `npm run audit:compliance` | 运行二进制、协议、版本同步与零外部依赖合规检查 |
| `npm run check:pack` | 执行全工作区 `npm pack --dry-run` |
| `node scripts/build-portable.mjs --out-dir dist-release` | 构建零二进制便携发布包并执行脱离 monorepo 的冒烟测试 |

## 提交流程

1. 从 `main` 分支创建功能/修复分支。
2. 保持改动最小且聚焦，新增或修复行为请补充对应的单元测试。
3. 提交 PR 前确保上述 `typecheck`、`build`、`test`、`audit:compliance` 全部通过。
4. 安全漏洞请勿在公开 Issue 披露，请参阅 [SECURITY.md](SECURITY.md) 通过私密安全公告报告。

## 插件贡献

官方插件（如 `y7nt-essentials`、`y7nt-anti-recall` 等）维护在官方插件仓库 `psenY/Y7NT-Plugins`，相关 PR 请提交至该仓库。
