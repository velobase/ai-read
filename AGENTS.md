# Project guidance

## 分支协作

- `velobase/ai-read` 的唯一主分支是 `prod`。各会话从最新的 `origin/prod` 开始工作，提交和 PR 统一以 `prod` 为目标。并行工作树可使用独立的本地分支，推送前先整合远端更新，禁止强推覆盖其他会话的提交。

## 目录与依赖

- 禁止创建 `packages/` 目录、内部 npm 包或 npm、pnpm、Yarn workspace。不要给业务目录单独配置 `package.json`、锁文件、版本号或构建流程。
- Web 和手机端分别放在 `apps/web/`、`apps/mobile/`。根目录的 `reading/`、`fiction/`、`api-client/` 是普通 TypeScript 源码目录，按业务直接导入。不要把公共代码收进 `core`、`server-core`、`shared` 等杂项目录。
- Web 和服务端依赖由仓库根目录的 `package.json` 和 `package-lock.json` 管理。Expo 手机端在 `apps/mobile/` 保留独立的依赖清单和锁文件，隔离 React Native 依赖。

## General rules

- Keep work focused on multilingual reading and evidence-based AI assistance.
- ByPage 原生支付和 Web 支付统一采用 velobase/velobase-harness 订单体系。先生成业务订单和支付记录，再调起渠道。以服务端验单驱动交易流水、订阅周期、幂等发货、退款或补单。所有渠道都必须能在后台按订单追溯，禁止绕开订单直接充值。
- Preserve browser-local data and keep API keys out of persisted UI state and source control.
- Unless the user explicitly requests otherwise, preserve complete server errors, including name, message, stack, causes, upstream error responses and request correlation. Do not encrypt, redact, truncate or omit diagnostic details by default. A generic client error must not replace the original server exception in logs. Keep logs within the existing protected logging system.
- Do not add or run unit, integration, or end-to-end tests unless explicitly requested by the user. Type checking, building, and static source review are allowed. Report unverified behavior honestly.
- Use original or properly licensed demo content. Do not commit users' books or notes.
- Do not run live paid model requests unless explicitly requested.
- Avoid adding hosted accounts, telemetry, or vendor-specific dependencies without a clear requirement.
- When the user asks Gemini or another named model to use CUA directly, do not substitute a workflow where Codex relays screenshots and executes that model's instructions. First check existing GitHub CUA skills, MCP servers, or CLI integrations. If direct integration cannot be completed, explain the blocker and stop unless the user explicitly authorizes an alternative.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
