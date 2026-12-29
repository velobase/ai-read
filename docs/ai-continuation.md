# 叶子阅读 · AI 续写故事

在 Web 或 App 的阅读器中选择「AI 续写」。确认页展示起始段落，可选中文或英文。留空方向即可自然续写，也可以指定希望如何展开。生成的正文标为 AI 续写，和原书、译文、笔记及阅读进度分开保存。读者可以回原文，或从任一已保存的段落另建分支。

## 从首页开始续写

在 Web 的 `/fiction` 或 App 的 Home 页打开作品。读者可选择开篇提供的行动，也可以自由输入。每轮按故事设定和读者指定的方向生成正文，提供三个可选行动或自然结局。封面来自[原创插画](fiction-covers.md)。从首页开始续写不会读取读者导入的书籍。

两种入口共用生成、流式响应、记忆和存档机制。没有原书来源的小说存档归属对应作品，带原书来源的续写存档归属对应书籍。两类存档分开列出，通知按读者身份和存档类型返回正确的入口。

## 原文和存档

- [共用客户端](../api-client/fiction.ts)按章节和段落 ID 定位读者所在处。定位失败或没有可用文字时不能开始。只有读者确认后才发送书名、章节和段落信息、本章开头到该段末尾的原文及续写要求。请求不附带后文、笔记、插图、PDF 文件或整本书对象。
- [服务端](../apps/web/src/app/api/continuations/route.ts)将原文保存在当前存档的第 0 段。写作模型获取原文和本分支的上下文，按原文的叙述视角和文体接写。模型生成的是想象的后续，可能和原作不符。
- `StorySave.source` 记录分支起点和原书锚点。共用的两条语言设定不包含读者内容，也不会发布到公开目录。已有故事存档仍绑定创建时的版本，在故事列表中按原身份打开。删除本机书籍不会删除服务端存档。
- 读者必须有生成权限。登录状态、访客权益和积分由服务端判断。建档和续写分别使用既有的 `fiction.start` 与 `fiction.turn` 计费配置。建档本身不请求生成模型。单独使用续写不会开启书库同步。

## 服务端接口

- `GET /api/continuations` 默认只列出当前身份的书内续写，按最近更新时间排序。传入 `catalog=zh` 或 `catalog=en` 则返回相应语言的已发布作品与当前身份的小说存档。可用 `bookId` 筛选本书，或用 `sessionId` 打开单个存档。Web 使用账号或本机访客标识，App 使用账号令牌或设备访客标识。
- `POST /api/continuations` 处理建档、续写、分支和改名。书中续写使用 `start` 提交 `source`，首页故事使用 `startStory` 提交 `storyId`，两者均传入 `language` 和 `requestId`。续写接受当前存档和末段 ID、操作 ID，以及方向文本或候选编号。正文通过 NDJSON 流式返回，最终帧包含持久化后的存档。

## 续写、分支与恢复

1. [建档](../fiction/saves.ts)将读者身份、作品版本和来源写入 `StorySave`。分支复制截至选定回合的 `StoryTurn`，保留回合 ID，之后分别推进。后续剧情和建议不会带入新分支。
2. [续写](../fiction/turns.ts)校验存档归属和当前末段。每个 `StoryAction` 由存档和行动 ID 唯一确定，关联一次 Workflow 运行、平台、模型快照与计费预留。单个存档同时只能有一个进行中的行动。断线重试应沿用原行动 ID。
3. [写作](../fiction/agents/writer.ts)通过 Vercel AI SDK 7 生成正文和选项。流式预览不改变存档。只有通过校验的回合才写入 `StoryTurn`。断开客户端不会取消服务器已接收的任务。恢复时会沿用已保存的步骤结果。若上游已收到请求但结果尚未保存，重试仍可能产生额外的上游费用。
4. [记事](../fiction/agents/memory.ts)按回合写入 `StoryMemory`。[剧情建议](../fiction/agents/director.ts)存入 `StorySuggestion`，供对应分支的后续行动参考。[场景检索](../fiction/memory/recall.ts)用 pgvector 在本分支的历史回合中查找相关情节。场景向量按回合与模型写入 `StoryEmbedding`，第 0 段原文不建向量索引。

## 模型与费用

平台默认模型由 PostgreSQL 的 `AiModel` 管理。主叙事使用 `fiction`，记事和剧情建议可分别配置 `fiction-memory` 和 `fiction-initiative`。向量检索使用 `fiction-embedding`，需要可用的 OpenRouter 凭据。后台的模型费率按模型 ID 匹配，单次读者行动可以对应多个模型请求。可通过 [AiRequest 与服务端日志](observability.md#ai-requests) 核对调用。

管理员在 [商品与计费](billing-payments.md#移动端-ai) 中分别选择 iOS 和 Android 的生成模型。开启免费后，该端无需登录即可使用 Vertex AI 上的 DeepSeek，建档和续写按 0 积分记账。游客按本地游客标识与问答、解释和章节翻译共享每天 20 次。推进一次故事或书内续写计 1 次，开档、后台处理和同一行动的重试不另计。登录后不受这 20 次限制。嵌入服务单独配置，Web 规则不变。

## 运行

1. 配置 PostgreSQL、pgvector 和直连的 `DATABASE_URL`。按[部署说明](deployment.md#platform-ai)配置服务端凭据。
2. 本地首次运行请在空数据库执行 `npm run db:migrate` 建表。禁止将[初始基线](deployment.md#prisma-baseline)直接部署到旧版数据库。
3. 在仓库根目录运行 `npm run dev`，打开 `http://127.0.0.1:4173`。[服务启动](../apps/web/src/instrumentation.ts)会初始化 [Workflow 5 Postgres World](../apps/web/src/lib/server/story-worker.ts)，并在同一进程消费队列。生产运行和权限见[部署说明](deployment.md#workflow-runtime)。

## 账号注销

[账号注销](../apps/web/src/lib/server/account-deletion.ts)在事务中调用[清理逻辑](../fiction/erasure.ts)，锁定该账号的存档，清理相应 Workflow 数据、记忆与向量。删除存档时，数据库级联清除相关回合、行动和剧情建议。
