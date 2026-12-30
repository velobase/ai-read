# 账号与身份

LIF 使用 [Auth.js v5 数据库会话](../apps/web/src/lib/server/auth.ts)和 [Prisma / PostgreSQL](../prisma/schema.prisma)。Google 和 Apple 是主要登录方式。管理员分别控制 Android 邮箱登录、Web 和 iOS 邮箱登录以及全平台邮箱绑定。

## 用户体验

- `/login`：启用邮箱登录后，Apple 和 Google 按钮下方会显示「邮箱登录」。点开后输入邮箱，再输入六位验证码。登录成功只允许返回本站相对路径，也可以继续以游客身份阅读。
- `/me`、`/me/profile`：区分游客与已验证账户；游客资料保存在本机，登录用户的昵称、简介与头像颜色保存到 PostgreSQL。
- `/me/account`：只读邮箱、稳定账户 UUID、创建时间、登录方式和邮箱绑定、当前及其他会话；可以撤销其他会话或退出当前账号。
- `/me/data`：明确的本机数据说明和“导入本机游客书库”。先显示书籍和笔记数量，确认后复制，保留游客原件及目标书库的已有版本。
- 本地阅读无需登录。Web 伴读与翻译沿用原有账号要求。开启[免费 AI](billing-payments.md#移动端-ai) 的 iOS 或 Android 端允许游客每天共享 20 次，登录后不受这 20 次限制。云书库同步仍需登录并单独授权。

## PostgreSQL

`prisma/schema.prisma` 包含 `User`、`Account`、`Session`：用户 UUID 独立于邮箱；登录身份由 `(provider, providerAccountId)` 唯一确定，不按邮箱自动合并账户。Google 必须返回已验证邮箱。没有密码登录、密码哈希、隐含管理员或凭空生成的账号。

**以下初始化命令仅用于空数据库。** Prisma 使用单一 `initial` 基线，禁止对旧版数据库直接执行 `migrate deploy`。本地启动时服务会自动初始化 Workflow，生产环境由迁移任务预建并授权，详见[部署说明](deployment.md#prisma-baseline)。

本地开发使用 `compose.yaml` 的独立 PostgreSQL 17 容器，端口 `127.0.0.1:54341`，数据存在 Docker 命名卷。没有复用其他项目的数据库或创建付费 Cloud SQL。线上可替换 `DATABASE_URL`，需单独准备托管数据库、TLS 和备份。

```sh
cp .env.example .env
# 分别生成 AUTH_SECRET 和 POSTGRES_PASSWORD，填入 .env；保持数据库 URL 密码一致。
openssl rand -hex 32
openssl rand -hex 32
npm ci
npm run db:up
npm run db:migrate
npm run dev
```

在仓库根目录执行 `npm ci` 会将 Prisma Client 生成到 `prisma/generated/`。[数据库连接](../prisma/database.ts)从 `prisma/generated/client.ts` 引入客户端。迁移使用 `migrate deploy`，不自动重置数据库。停止容器可用 `docker compose stop postgres`；不要使用 `down -v`，它会删除数据库卷。本机回环地址未启用认证时可使用游客模式。

## 邮箱验证码

管理员在[登录设置](https://leafread.ai/admin/authentication)分别控制「Android 邮箱登录」「Web 和 iOS 邮箱登录」和「绑定邮箱」。绑定开关对所有平台生效。邮箱登录控制验证码注册、登录及商店审核账号的固定码，绑定邮箱控制已登录用户新增邮箱登录方式。关闭任一项会隐藏相应入口、停止发码和验码，并作废该用途的未使用验证码。已有邮箱关联、会话、书库和 Apple、Google 登录不受影响。仅有邮箱登录方式的用户在登录开关关闭期间无法重新登录。

Web 服务使用 `RESEND_API_KEY` 和 `AUTH_EMAIL_FROM` 发送登录邮件。缺少任一项就隐藏邮箱入口。验证码不依赖运营订阅、退订、邮件回调或收信 MX。发信域名须在 Resend 完成发送验证。

- Web 通过 `POST /api/auth/email/send` 提交邮箱和语言，保存响应中的 `challengeId`，再用 `POST /api/auth/email/verify` 提交挑战 ID 和六位数字字符串。成功时写入现有 Auth.js 的 HttpOnly 会话 Cookie。
- 已登录时从账号设置绑定，使用 `/api/account/email/bind/send` 和 `/api/account/email/bind/verify`。两步必须属于同一有效会话。普通账号只能绑定原邮箱。Apple 隐藏邮箱用户可在重新登录后 15 分钟内向其他地址发起绑定，原资料邮箱和通知地址不变。
- 手机端使用相同路径，在 `/api/` 后增加 `mobile/v1/`。未登录时通过 `X-Bypage-Client` 选择 Android 或 iOS 的登录开关，缺少平台信息时不显示入口。发码和验码要求请求体平台与该标头一致，验证码与签发平台绑定。原生模块消费登录响应并保存凭据。绑定使用现有 Bearer 会话。查询 `GET /api/mobile/v1/account/email` 返回的 `enabled` 在未登录时表示能否邮箱登录，已登录时表示能否绑定邮箱。已有绑定地址仍可查看。
- [验证逻辑](../apps/web/src/lib/server/email-auth.ts)在 PostgreSQL 中保存带服务端密钥的验证码摘要。有效期 10 分钟，输错 5 次或重发后失效。每个邮箱间隔 60 秒，每小时最多 5 封，每个 IP 每小时最多 30 封。发送失败仍计入配额并废弃验证码。后续发码时清理超过 1 小时的记录。
- 邮箱统一去除两端空格并转小写。通过验证后，首次使用的新邮箱创建用户和 `email` 身份。老账号须先用原方式登录再主动绑定。既有大小写冲突拒绝自动关联，避免将书库、订单或余额归到另一个用户。验证码消费和身份写入或会话创建在同一事务提交。

### 商店审核账号

仅在对应平台的邮箱登录开启时使用以下流程。关闭期间不要将邮箱验证码作为提审登录方式。

LIF 生产环境的两个审核账号已开通，分别拥有独立的书库和钱包。两者均无管理员权限，开通时的 18 项会员功能可不限次数使用至 2099 年 12 月 31 日（UTC），不自动续费。

| 提审平台 | 登录邮箱 | GCP Secret Manager |
| --- | --- | --- |
| Apple App Store | `apple-review@leafread.ai` | [lif-apple-review](https://console.cloud.google.com/security/secret-manager/secret/lif-apple-review/versions?project=project-5d0aab6e-1e10-4d20-952) |
| Google Play | `google-review@leafread.ai` | [lif-google-review](https://console.cloud.google.com/security/secret-manager/secret/lif-google-review/versions?project=project-5d0aab6e-1e10-4d20-952) |

**提审时**，从对应 Secret 的线上版本取冒号后的六位数字作为固定验证码。只向该商店提供本行邮箱和六位码。不要提交用户 UUID 或完整 Secret，也不要把明文验证码写入 Git。

**登录时**，选择「邮箱登录」，输入审核邮箱，点「发送验证码」，直接填入对应的固定码。每次登录都要点一次发送，固定码可重复使用，无需收信或额外验证。

可复制到商店审核备注的英文说明如下。

> Tap **Sign in with email** below the Apple and Google buttons. Enter the review email address provided, tap **Send code**, then enter the six-digit code provided with the account. No email will be sent. You can reuse the same code each time you sign in.

#### 权限与维护

- 仅为预留的两个地址启用。服务端在申请和验证时都核对预置的用户 ID、邮箱、唯一的 `store-review` 邮箱身份和非管理员状态。缺少凭据、账号被删除或身份不一致时拒绝登录。预留地址不能注册、绑定或改用普通验证码。
- 每次申请生成独立的单次挑战，10 分钟有效，输错 5 次作废。每个审核账号一小时内的挑战合计最多输错 10 次，每个 IP 仍限每小时 30 次申请。多台设备可以同时申请。
- 初次开通时为每个账号生成独立的 UUIDv4 和随机六位码。将 `用户 UUID:六位码` 分别保存到上表的两个 Secret，通过 `leafread-runtime` 注入 `LIF_APPLE_REVIEW` 和 `LIF_GOOGLE_REVIEW`。
- 在可访问目标数据库的 Web 容器中通过标准输入执行 `node --input-type=module - "$APPLE_USER_ID" "$GOOGLE_USER_ID" < scripts/provision-review-accounts.mjs`。参数仅传 UUID，单独开通一方时在另一方位置传 `-`。脚本在事务中拒绝覆盖已有身份，按开通时的计费项目授予不可售、不续费、零积分的审核会员，并记录授权。审核账号不能合并游客订单。
- 轮换时保留用户 UUID，更新该商店的 Secret 版本和运行时配置，然后滚动更新 Web 实例。停用时移除该项运行时配置并滚动更新。已有会话按原有效期存续，需要立即退出时同时撤销该账号的会话。

## Google OAuth

配置 `AUTH_ENABLED=true`、`AUTH_SECRET`、`AUTH_GOOGLE_ID`、`AUTH_GOOGLE_SECRET`、`DATABASE_URL` 和 `APP_ORIGIN`。启用认证但配置缺失时拒绝访问，不会回退成可匿名调用的 AI 网关。带公网 `APP_ORIGIN` 的实例也要求认证完整。

Google Cloud 项目：`velobase-ai-read-auth`，客户端名称：`AI Read Local Web`。当前为 External / Testing；已加入项目所有者的 Google 账号作为开发用户，没有发布为公共应用。客户端只申请 `openid email profile`，不申请邮件、文件、日历或后台离线访问。

本地 Web 客户端已配置以下回调地址：

- `http://127.0.0.1:4173/api/auth/callback/google`
- `http://localhost:4173/api/auth/callback/google`

`127.0.0.1` 和 `localhost` 的浏览器存储仍彼此独立，请保持原有访问地址。不要为两个本地别名配置固定 `AUTH_URL`；Auth.js 从经代理校验的 Host 和协议计算回调地址。上线后使用 HTTPS 的 `APP_ORIGIN`、对应 Google 回调地址和独立生产凭据；正式域名、品牌主页、隐私政策和 OAuth 发布需要随上线完成。

凭据仅写入 Git 忽略的 `.env`，文件权限为 0600；不记录在此文档或前端。开发配置不会携带到别人克隆的仓库。

## 会话与请求边界

- 服务端数据库会话，30 天寿命。Cookie 为 HttpOnly / SameSite=Lax，HTTPS 使用 Secure 和 `__Secure-` 名称。
- PG 只保存会话令牌的 SHA-256 摘要；会话列表不返回令牌或摘要。OAuth access / refresh / ID tokens 不写数据库。
- Google 流程校验 PKCE、state 和 nonce；邮箱不允许由资料 API 改写。
- 撤销会话按服务器确认的用户 ID 过滤，立即阻断其后续 API 调用；浏览器在获得焦点、身份广播和 60 秒刷新时更新身份。
- `apps/web/src/proxy.ts` 校验 Host，重建可信的 forwarded-host/proto。修改资料、撤销会话等写请求必须具有同源 Origin；Google GET 与 Apple 表单回调由 Auth.js 校验 OAuth 防护值。
- `/api/account` 的 PATCH 仅允许昵称、简介、预定义头像颜色；读取和写入都从会话取得用户 ID。客户端不能指定目标用户。
- 服务端认证日志保留具体错误名称、消息、完整堆栈、cause、数据库错误元数据和上游错误响应；原生认证错误沿用请求的 trace ID。客户端仍返回简洁错误码，不能用它替代服务端异常。除非用户明确要求，不自行加密、脱敏、截断或省略诊断详情；日志沿用已有受控访问机制。

## 本地数据归属

原 `ai-read` IndexedDB 和原 localStorage key 保留，定义为游客空间。数据库以增量方式升级到 v2，不删除原对象仓库。登录用户使用 `ai-read:user:<UUID>` 数据库；阅读设置、书架 metadata、活动书籍、返回位置也按 UUID 区分。账户资料读取服务端身份，不把它当作 localStorage 的登录凭据。

身份确定前不挂载阅读组件；页面生命周期内固定存储空间，身份变化强制完整重载，清除内存 API Key 并中断请求，避免旧异步保存被写到新账号。跨标签信号只发送时间戳，不发送邮箱、书籍或令牌。

这属于应用层的账户空间划分，不是对同一操作系统使用者的加密保护。服务器撤销会话不能远程删除浏览器文件；登录后的书籍与阅读数据通过 `/api/sync` 同步到当前部署，游客数据不自动上传。删除浏览器站点数据会丢失游客数据及未同步的修改，请先逐个账号导出备份。

同步接口只信任服务端会话的用户 ID，所有实体按用户隔离，并校验 `x-reader-user` 与会话一致，避免切换账号时旧请求进入新账号。每条记录使用版本校验和 mutation ID；服务端短事务串行化同一账号写入，保留删除标记。客户端将本地修改与待同步记录放在同一 IndexedDB 事务内；书架和偏好沿用 localStorage，并在重启时对账。完整实体和冲突规则见 [架构说明](architecture.md)。

## 验证范围

遵从项目偏好，不编写或运行单元、集成和端到端自动化测试，不调用付费模型。交付执行 Prisma 生成、迁移、TypeScript 检查、生产构建与静态审阅。真实 Google 登录回调、跨设备会话撤销、同步、断网重连、冲突处理及用户书库迁移由用户验收。

参考：[Auth.js Google](https://authjs.dev/getting-started/providers/google)、[Prisma adapter](https://authjs.dev/getting-started/adapters/prisma)、[Prisma PostgreSQL](https://www.prisma.io/docs/orm/overview/databases/postgresql)。

## iOS 原生授权（LeafRead 1.0.1）

Apple 使用 `ASAuthorizationController`，Google 使用官方 Google Sign-In iOS SDK 9.2.0（仅基础身份 scopes）。原生模块内接收提供方令牌，JS 只获得公开账号和会话信息。App 恢复时直接读取原有 Keychain 会话，不依赖浏览器 Cookie，也不会因为 Google SDK 中存在旧账号而在退出后自动重新登录。

`POST /api/mobile/v1/auth/native/challenge` 签发五分钟 nonce / PKCE challenge；`token` 校验提供方签名、issuer、audience、nonce，Google 同时限制 `azp` 为 `AUTH_GOOGLE_IOS_ID`。数据库消费 challenge 的摘要，防止跨实例重放。Apple 原生 client ID 为 `com.velobase.bypage`；Web Services ID 保持独立，注销时分别撤销对应授权。

账号按现有 `provider + providerAccountId` 找回。相同邮箱的不同提供方不自动关联，界面提示使用原登录方式。已删除旧手机浏览器授权页面、换码接口、旧会话解析与回退分支；旧版需更新并重新登录。原生授权初始只授予 `account_ai`，`library` 需要界面显示当前邮箱并单独确认 `library_sync`，不会上传本机书籍。同步授权复用当前会话，重试丢失的响应不会导致凭据失效。

`refresh` 在每次前台恢复时验证并续期有效移动端会话，最长延至未来 30 天，并限制自创建起 180 天后重新认证。过期、撤销或已删除账号的会话不能续期。网络失败保留本机状态；401 清理凭据。原生与 JS 层均校验原会话身份，防止迟到回调覆盖新登录。

新增服务器环境变量 `AUTH_GOOGLE_IOS_ID`：在既有 Google OAuth 项目中为 bundle `com.velobase.bypage` 创建的 iOS 公共客户端 ID。App 的 `GIDClientID`、`GIDServerClientID` 和反向 URL scheme 与控制台配置匹配。Apple 私钥及 Google Web secret 仅位于服务器；客户端 ID 是公共标识。Google App Check 没有启用，也没有请求 Gmail、Drive、电话号码等附加权限。

验证范围：静态类型检查与生产构建；模拟器仅手动检查授权入口。完整登录、回跳、会话续期和账号删除由用户自行验证，不运行自动化测试。
