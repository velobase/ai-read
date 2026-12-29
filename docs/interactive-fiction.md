# 叶子阅读 · 互动小说

Web 的 `/fiction` 和 App 底部的「互动小说」共用 [API 客户端](../api-client/fiction.ts)。[Web 路由](../apps/web/src/app/api/stories/route.ts) 负责读者身份、请求校验和 NDJSON 流式响应，通过 [`@/fiction`](../fiction/index.ts) 完成开局、读档、续写、重命名与分支操作。

引擎直接基于现有 PostgreSQL（`public` schema）与 Vercel AI SDK（`ai` + `@ai-sdk/openai-compatible`）无状态运行，无单写者锁，支持多副本水平扩展与无停机滚动发布。

## 服务端接口

- Web 路由根据登录状态和本机预览配置决定生成权限，再调用 `storiesFor(owner, { canGenerate })`，提供 `catalog`、`start` 和 `open`。
- `open(id)` 先验证存档归属，之后可调用 `read`、`rename`、`fork` 或 `advance`。
- [账号注销](../apps/web/src/lib/server/account-deletion.ts)直接依赖 PostgreSQL 外键 `ON DELETE CASCADE` 自动清理该账号的剧情树、回合节点、摘要与存档。

## 本地运行

1. Node.js 22.19 或以上版本。在仓库根目录运行 `npm ci` 安装 Web 和服务端依赖；开发手机端时再运行 `npm run mobile:install`。
2. 在仓库根目录的 `.env` 中提供 `DATABASE_URL`、`AI_BASE_URL`、`AI_MODEL`、`AI_API_KEY`。模型服务需支持 OpenAI Chat Completions 协议与流式输出，密钥只在服务端读取。
3. 执行 `npm run db:migrate` 建表并导入三篇中英双语原创剧本。封面与生成记录见 [插画说明](fiction-covers.md)。
4. 运行 `npm run dev`。本机免登录预览需要 development 模式、仅回环监听、`APP_ORIGIN=http://127.0.0.1:4185`、`PORT=4185`，不配置登录提供商，并关闭 `AUTH_ENABLED`。正式环境的续写需要登录。

## 剧本双层结构、存档与零拷贝分支

- **剧本物理分层**：`Story` 控制上架和封面，`StoryRevision` 保存单语种不可变剧本 `script`，在结构上拆为三层：
  - `catalog`：书架展示用的标题、类型与简介；
  - `public`：叙述者可见的公开视角、文风、开场处境、角色外在特征、开篇正文与初始选项（不含任何幕后真相）；
  - `secret`：仅幕后导演可见的世界真相、时间压力阶梯、角色隐藏动机与认知边界、多结局收束原则。
- **树形回合与 O(1) 分支**：一次开局创建一棵 `StoryTree` 和第 0 轮 `StoryTurn`。平行分支共用同一棵 `StoryTree`，每个 `StorySave` 仅保存指向当前末端 `headTurnId` 的存档指针与列表摘要字段（书架读取零 N+1）。读者从任意历史回合点击分叉（`fork`）时，仅新增一条指向该回合节点的 `StorySave`，无需复制历史节点或回放后台任务。

## 三个物理隔离视角怎样协作

单次续写按信息可见边界严格拆为三个实时视角，防止真相剧透、选项穿帮与多角色串台：

1. **视角 1：全知世界导演（`director`）**
   - 唯一允许读取 `script.secret` 的角色。它不读长篇历史散文，只接收恒定约 2k tokens 的高密度输入：`public + secret`、上一轮结束时的紧凑世界账本 `worldState`、上一轮最终落地的正文与本轮玩家行动。
   - 单次结构化输出同时完成两件事：核对上轮正文更新紧凑的 `worldState`（记录事实、各角色 `knows / unawareOf` 认知边界与原样字面约定，自动移除已解决线索），并输出本轮脱敏舞台指令 `stageCue`（在场角色、客观结果、主角感官可察觉的表象线索、NPC 外在反应、时钟推进与可选结局标题）。
2. **视角 2：受控镜头叙述（`narrator`）**
   - 物理隔绝 `script.secret` 与 `worldState`。上下文采用静态 `script.public` + 原生多轮 `user(行动) / assistant(纯正文)` 对话历史（剥离历史未选选项，最大化命中模型侧 Prompt Prefix Cache）+ 本轮行动与 `stageCue`。
   - 直接流式输出纯小说正文，无 JSON/XML 包裹，首字即刻推送至客户端。
3. **视角 3：玩家盲视选项（`agency`）**
   - 物理隔绝 `script.secret` 与 `stageCue`。仅读取主角公开身份与最近两轮读者真正看到的正文，站在主角有限认知生成 3 个方向互异的行动选项。
   - 若导演已判定本轮进入自然结局（`endingTitle` 非空），直接跳过该步收束全文；若该步偶发异常，单独降级兜底，绝不丢弃已流式展示的正文。

## 长程步进式前情摘要与并发控制

- **步进式公开摘要（[`summarizer.ts`](../fiction/summarizer.ts)）**：前 20 轮完整保留原生多轮正文以吃满前缀缓存。从第 15 轮起，后台提前按 10 轮步长生成纯公开前情纪要 `StorySummary`（同样不接触 `script.secret`）并挂载在对应 `StoryTurn` 节点上；超过 20 轮后每 10 轮平滑切换一次前缀锚点，所有同源分支自动共享。
- **单存档短租约与重连（[`advance.ts`](../fiction/advance.ts)）**：续写按单条 `StorySave` 获取 20 秒短租约并每 8 秒心跳续期，不同玩家与不同分支完全并行。玩家切后台或刷新重连同一 `actionId` 时，同实例直接重新挂接内存实时文本流，跨实例自动等待当前回合落库返回，不报冲突错误；即便进程意外终止，租约也会在 20 秒内自动释放。
- **模型配置（[`llm.ts`](../fiction/llm.ts)）**：`StoryModel` 表按 `role`（`default`、`director`、`narrator`、`agency`、`summarizer`）配置模型与采样参数。首次运行由环境变量 `AI_BASE_URL` 与 `AI_MODEL` 自动初始化 `default` 行；各角色可指定同端点下的不同型号，默认关闭额外推理思考 token 以降低首字延迟与成本。
