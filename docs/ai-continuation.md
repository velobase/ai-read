# 叶子阅读 · AI 续写与互动小说

在 Web 或 App 的阅读器中选择「AI 续写」。确认页展示起始段落，可选中文或英文。留空方向即可自然续写，也可以指定希望如何展开。生成的正文标为 AI 续写，和原书、译文、笔记及阅读进度分开保存。读者可以回原文，或从任一已保存的段落另建分支。

## 互动小说

在 Web 的 `/fiction` 或 App 底部的「互动小说」打开作品。读者可选择开篇提供的行动，也可以自由输入。每轮按故事设定和玩家行动生成正文，提供三个可选行动或自然结局。封面来自[原创插画](fiction-covers.md)。互动小说不会读取读者导入的书籍。

两种入口共用生成、流式响应、记忆和存档机制。没有原书来源的小说存档归属对应作品，带原书来源的续写存档归属对应书籍。两类存档分开列出，通知按读者身份和存档类型返回正确的入口。

## 原文和存档

- [共用客户端](../api-client/fiction.ts)按章节和段落 ID 定位读者所在处。定位失败或没有可用文字时不能开始。只有读者确认后才发送书名、章节和段落信息、本章开头到该段末尾的原文及续写要求。请求不附带后文、笔记、插图、PDF 文件或整本书对象。
- [服务端](../apps/web/src/app/api/continuations/route.ts)在同一 Next.js 进程中通过 [Pi Durable](../fiction/pi/harness.ts) 管理续写。原文保存在读者会话的第 0 段。写作模型获取原文和本分支的上下文，按原文的叙述视角和文体接写。模型生成的是想象的后续，可能和原作不符。
- `StorySave.source` 记录分支起点和原书锚点。共用的两条语言设定不包含读者内容，也不会发布到公开目录。已有互动小说存档仍绑定创建时的版本，在互动小说目录中按原身份打开。删除本机书籍不会删除服务端存档。
- 读者必须有生成权限。登录状态、访客权益和积分由服务端判断。建档和续写分别使用既有的 `fiction.start` 与 `fiction.turn` 计费配置。建档本身不请求生成模型。单独使用续写不会开启书库同步。

## 服务端接口

- `GET /api/continuations` 默认只列出当前身份的书内续写，按最近更新时间排序。传入 `catalog=zh` 或 `catalog=en` 则返回相应语言的已发布作品与当前身份的小说存档。可用 `bookId` 筛选本书，或用 `sessionId` 打开单个存档。Web 使用账号或本机访客标识，App 使用账号令牌或设备访客标识。
- `POST /api/continuations` 处理建档、续写、分支和改名。书中续写使用 `start` 提交 `source`，互动小说使用 `startStory` 提交 `storyId`，两者均传入 `language` 和 `requestId`。续写接受当前存档和末段 ID、操作 ID，以及方向文本或候选编号。正文通过 NDJSON 流式返回，最终帧包含持久化后的存档。
- [服务启动](../apps/web/src/instrumentation.ts)调用 `resumeStories()` 恢复任务。[账号注销](../apps/web/src/lib/server/account-deletion.ts)在注销事务中调用 `eraseAccountStories` 清理读者数据。

## 本地运行

1. Node.js 22.19 或以上版本。在仓库根目录运行 `npm ci` 安装 Web 和服务端依赖。开发手机端时再运行 `npm run mobile:install`。使用已安装 pgvector 的 PostgreSQL，或者使用本项目 Compose 的 PG17 镜像。首次迁移需有安装 vector 扩展和创建 schema 的权限。运行账号在同一数据库内的 `leaf_fiction` schema 需要 USAGE 和 CREATE。
2. 在仓库根目录的 `.env` 中提供 `DATABASE_URL`、`AI_BASE_URL`、`AI_MODEL`、`AI_API_KEY`。续写需支持 Chat Completions、流式输出和严格 JSON Schema。使用 OpenRouter 时将地址设为 `https://openrouter.ai/api/v1`，嵌入可共用该密钥。若使用其他续写服务，单独提供 `OPENROUTER_API_KEY`。密钥只在服务端读取。
3. 执行 `npm run db:migrate` 建表。部署必须包含 `20261231001000_reader_continuations` 迁移，它新增可空来源字段和两条未公开的语言设定，不重写已有存档。含早期预览数据的库应先停写并备份，核对所有旧节点、存档归属和分支切点后导入 Pi。存档缺少有效绑定会拒绝读取，不会根据数字 ID 自动认领。
4. 运行 `npm run dev`。本机免登录预览需要 development 模式、仅回环监听、`APP_ORIGIN=http://127.0.0.1:4185`、`PORT=4185`，不配置登录提供商，并关闭 `AUTH_ENABLED`。访客推进剧情会消耗平台的模型额度。正式环境按账号和访客权益判断是否可以续写。
5. 在 `apps/mobile` 以 `BYPAGE_MOBILE_ENV=development` 和 `BYPAGE_MOBILE_API_ORIGIN=http://127.0.0.1:4185` 生成和构建 iOS Debug 包。在同样的环境下启动 Metro。打开书架中的一本书，从阅读工具进入续写。

## 单机追踪

完成本地运行的前三步后，在仓库根目录执行 `npm run fiction:trace`。输入「继续」、续写方向或已有选项编号，空行结束。默认使用脚本中的原创示例，也可用 `--excerpt` 提供原文。续写、记事、剧情提议和嵌入按实际调用计费。

```sh
npm run fiction:trace -- 继续 1 1 2
npm run fiction:trace -- --story tide 2 1
npm run fiction:trace -- --excerpt "钟响时，岛上的灯同时熄灭。" --full -i "写出守灯人的视角"
```

[脚本](../scripts/trace-fiction.ts)直接调用 `storiesFor` 的开局、读档和续写。每轮分别记录从模型请求到首个数据块、从提交行动到首次正文预览、前台完成和后台完成的耗时。为方便逐轮核对，脚本等后台任务完成再接受下一轮输入，`-i` 在给定行动跑完后继续交互。

本机 PostgreSQL 账号需有建 schema 的权限。脚本使用临时 schema 隔离存档、Pi 会话和向量，正常退出时清理。完整模型请求体、响应原文、Pi 追踪树和费用保存在 `work/fiction-traces/*.jsonl`，含书中原文和读者输入，请勿公开。加 `--full` 同时在终端打印全文。

## 存档与版本

- StorySave 将读者、版本、存档名称和 Pi conversationId 关联起来。服务端先验证账号或访客归属，客户端只持有公开 UUID。分支沿用原来的 revisionId，原书发生变化也不会改写已有分支。Pi 的 leafread.save 文档单独绑定存档 UUID、读者和版本。读取、生成和建索引都要核对绑定。
- Pi 会话保存行动、模型回答和剧情条目。读者只看得到已提交的 leafread.turn，内部回答、生成过程和记忆不会直接出现在阅读接口中。

## 从选择到正文

1. [建档](../fiction/saves.ts)用 Harness.createConversation 的 init 写入截至当前段的原文和初始记忆。浏览开篇无需模型调用。读者改选时，在已提交的剧情条目上调用 Conversation.fork。建档和分支以客户端请求 UUID 标识存档。Pi 将创建回执与新会话一并写入，关系表在独立事务登记。客户端带原编号重试可补齐中断的登记。
2. [续写入口](../fiction/turns.ts) 在同一个提交中校验进度，配置本轮模型并用 Conversation.admit 接收行动。Pi 以 actionId 去重，忙时拒绝同一条线的其他行动。断网重试沿用原编号，确认终止且没有提交剧情后才换新编号。
3. [故事扩展](../fiction/pi/extension.ts) 在 GenerationTask.beforeRequest 中读取当前分支、锁定的作品版本和角色记录，组装本轮上下文。Harness 经 pi-ai 调用模型。Conversation.watch 推送的临时正文只做预览，读者退出不取消任务。读档时若 Pi 仍在为当前进度续写，App 和 Web 会用原 actionId 重新接收这次提交的正文。
4. onYield 校验正文、三个不同的选项或无选项的结局。CommitTurn 在同一个 Pi 事务内追加剧情、安排后台记事并结束提交任务。Submission.wait 结束后再核对行动对应的剧情条目。无效回答不会成为分支起点或下一轮上下文。
5. Node 服务启动时调用 Harness.resume，按 Pi 保存的任务阶段继续。模型请求发出后、结果保存前若进程中断，恢复可能产生新的上游费用。存档去重无法保证上游只计费一次。

## 三个 Agent 怎样协作

三个角色共用一个 Harness。每个角色有独立的系统指令、输入和输出结构。只有演戏使用会话的 GenerationTask。后台角色通过 Pi Durable 的会话级 background 任务调用 pi-ai，不向读者会话追加助手消息，也不会自动发起下一次续写。

1. [续写](../fiction/agents/writer.ts)负责当轮所有角色、正文和下一步选择。它同时拿到已整理的角色档案、未整理完的正式剧情和最近一轮原文，读者可以在后台记事期间继续选择。
2. [记事](../fiction/agents/memory.ts)按正式回合顺序处理。同一分支只运行一个记事任务。姓名、性别、称谓和身份只补空位。事实、个人认知、关系和线索按主体和键更新。每次提交同时保存该轮增量、分支记忆、任务进度并安排索引。失败后 Pi 定时重试两次，仍然失败则保留缺口，下一次读档或推进时重接。
3. 连续三轮日常停滞或连续四次点选可触发[情节建议](../fiction/agents/director.ts)。回放、积压、结局、明确休息或读者已在续写时跳过。触发后重新计数。它可以不提建议，或根据过去某轮提出一个有条件的事件。提交前再次核对当前进度，提议只供这个分支的下一步参考。只有写进正文的事件才会进入记忆。

分叉时 Pi 把可回溯文档还原到所选剧情提交的切点。后台记忆可能晚于该提交。新线只补记切点内可见的回合，按原会话和回合 UUID 复用已有增量，绝不复制母线当前的完整记忆或待用提议。如果原增量还未落库，分支可能独立调用一次记事模型。

## 记忆与模型

- [世界状态](../fiction/memory/world.ts)用 Pi rewindable 文档和文档族保存已知事实、未决线索和各个角色的认知。fork 使用 asOf 回到选定回合。早期单文档记忆在打开对应切点时升级，保留记录来源回合。角色所知由记录和提示词约束，单次叙事仍可能误用其他角色才知道的内容。
- [索引和召回](../fiction/memory/recall.ts)由 `IndexSceneTask` 和上下文检索逻辑负责。记事完成后，索引任务用 OpenRouter 的[嵌入接口](https://openrouter.ai/docs/api_reference/embeddings)异步索引续写方向和场景摘要。第 0 段的原文不进入向量索引。索引按模型名和回合 UUID 去重，进度按分支记录。模型由 StoryModel 的 fiction-embedding 行指定，默认 baai/bge-m3，单独计费。
- 记事和情节建议分别读取 StoryModel 的 `fiction-memory` 和 `fiction-initiative` 行，未配置的角色使用 `fiction`。可分别调整模型和生成参数，服务地址必须与主生成端点一致。三种调用分别计费。普通续写通常调用两次生成模型，有提议任务时再调用一次。
- 生成前在当前分支的历史回合中用 pgvector 计算余弦距离，结合精确匹配、读者原话和上轮正文。嵌入服务异常时记录错误，仍可用剧情和角色记忆续写。下次成功续写会补齐索引。
- StoryModel 的 fiction 行控制续写服务和模型。首次使用从环境变量初始化，首次识别 OpenRouter 型号时从 Pi 目录导入能力及成本，之后从数据库读取。同一服务端点的已用型号保留配置快照，供切换型号后恢复任务。更换端点会停用原端点的目录。其他端点需填写 parameters.capabilities，见[模型配置](../fiction/pi/models.ts)。未指定输出长度时采用上游默认值。

## 部署边界

Pi Durable 1.12 的 Harness 借助 [chord-postgres](https://github.com/Tctcl/chord-postgres#before-you-use-it-in-production) 在同一个 PostgreSQL 数据库内持久化。每个存储只支持一个写进程，使用直连或会话级连接池。更新服务时优先让旧写进程先释放连接。若发生短暂重叠，新进程在后台重试取得写连接，再由 Pi 恢复任务。此时 AI 续写可能暂时不可用。备份与恢复需要同时包含 public 和 leaf_fiction 两个 schema。

## 账号注销

新建存档与账号注销通过用户行锁互斥。Pi 1.12 没有按会话彻底删除历史的公开接口。[注销清理](../fiction/erasure.ts) 只在账号注销验证通过后执行。Apple 授权撤销完成后，新续写短暂排队，等待其他读者已在执行的前台任务。随后关闭本进程的 Harness，取得与 chord-postgres 一致的排他锁，核对存储版本、会话归属和分支关系，再在同一个 PostgreSQL 事务内清理原文、任务、文档、向量和账号。注销事务超时、锁被占用或归属不一致时会中止注销，需稍后重试。升级 Pi 或存储适配器时，必须重新核对清理代码使用的表结构和锁语义。
