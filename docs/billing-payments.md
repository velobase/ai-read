# ByPage 三端支付接入

## 发布前

支付、补单与对账表都包含在 [Prisma 初始基线](deployment.md#prisma-baseline) 中。首次部署先初始化空库，再启动服务。生产环境使用独立的 HTTPS 域名、数据库、Stripe 商户密钥和商店凭据。服务端通过部署环境读取根目录 `.env.example` 对应变量。每次新购买都从后台创建订单和支付记录，平台凭据只保存在服务端。

后台负责发布商品、渠道映射、展示条件、会员权益和积分规则。商店和 Stripe 中的商品、审核、税务、结算以及回调凭据仍由各渠道管理。后台的支付就绪状态表示配置项已填，无法证明外部后台已经启用、权限完整或商品可售。生产默认关闭沙箱。需要验证时优先通过独立环境或明确的钱包名单放行，避免把测试积分发给正式用户。沙箱与正式交易号分开，获准的沙箱交易仍会记入该账号的钱包。

## 移动端 AI

在 `/admin/billing` 的「基础设置」分别选择 iOS、Android 的常规模型。两端初始均使用平台默认模型，免费开关默认关闭。启用 GCP DeepSeek 或免费 AI 前，先[配置 Vertex AI](deployment.md#platform-ai)。项目 ID 缺失时无法发布启用配置。填写项目 ID 后仍需确保运行身份有模型访问权限。

- 在「模型价格」填写 DeepSeek 模型 ID、上下文窗口、最大输出能力和推理强度。初始 ID 为 `deepseek-ai/deepseek-v4.1-flash-1017-maas`。能力字段不限制请求长度。使用相同 ID 维护每百万 Token 的输入、缓存和输出成本与售价，另填积分兑换率。未录入费率时按计费项目单价结算 Token，无法核算实际模型成本。
- 开启某个平台的免费 AI 后，该端无需登录即可使用 GCP DeepSeek。无需余额或会员，不消耗新人次数及会员额度。关闭后恢复该端的常规模型和计费规则。Web、云同步权限和其他付费项目不变。
- 游客按本地游客标识每天共享 **20 次**。提问或解释一次、翻译一章、推进一次互动故事或书内续写各计 1 次。开档不计次，关键词检索、后台批次和同一操作的重试不另计。登录后不受这 20 次限制。
- 免费独立于平台计费开关。即使关闭钱包入口，成功使用仍会写入一条金额为 0 的 `ai_free` 积分流水。`billing_hold` 保存平台、配置版本、计量单位、原价、用量和实收。上游调用成本见 [AiRequest](observability.md#ai-requests)。用户免单不代表上游免收费用。
- 选择「审核并发布」查看差异与影响。已预留的调用按原报价结算。异步翻译使用章节入队时记录的平台，在发起各批次调用时读取配置。

## Stripe Web

1. 设置 `APP_ORIGIN` 为站点 HTTPS 源地址，`STRIPE_SECRET_KEY` 为对应环境的服务端密钥，`STRIPE_WEBHOOK_SECRET` 为该接收端的签名密钥。使用专属商户，支持直连 Stripe 账户，拒绝 Connect 代收事件。使用受限密钥时允许读取价格、账单、账单支付、订阅、付款及退款，创建客户、Checkout 会话、Portal 配置和会话，读取相关资源、关闭 Checkout 和取消订阅。
2. 为每个在售项创建固定单价 Price。一次性包用一次性价格，月付和年付用每月或每年收取一次的 licensed 价格。后台 Web 渠道商品号填 `price_…`，金额按该币种最小单位录入，币种用大写三字母码。换价时用新 Price ID，旧映射停用后保留。扣款按一项、一件及全额支付核对，暂不支持多商品账单、计量价格、抵扣券、按比例补差、自动货币转换或使总额偏离配置金额的附加税费。
3. 注册 HTTPS POST `/api/billing/webhooks/stripe`。使用标准快照事件，建议与项目安装的 Stripe SDK 一致的 `2026-12-16.endive` API 版本。订阅下表事件，代理层保留 `Stripe-Signature` 和原始请求字节。

| 事件                                                                     | 用途                                       |
| ------------------------------------------------------------------------ | ------------------------------------------ |
| `checkout.session.completed`、`checkout.session.async_payment_succeeded` | 核验订单、客户、明细和实际支付             |
| `checkout.session.expired`                                               | 核实会话过期后释放未付款预留               |
| `invoice.paid`                                                           | 首期、续费和换档后首张全额账单             |
| `customer.subscription.updated`、`customer.subscription.deleted`         | 更新自动续费、取消和终止状态               |
| `charge.refunded`、`refund.created`、`refund.updated`                    | 汇总成功退款，按累计金额处理部分及全额退款 |

付款成功或取消后回到 `/me/billing?checkout=success` 或 `/me/billing?checkout=cancel`。仅支付渠道回调和服务端主动核对能触发到账。取消页面不证明收款已终止。链接从锁价起有效约 31 分钟，预留 32 分钟。支付超时重试沿用原订单号，确认已关闭后重新选择商品。

用户从 `/me/billing` 打开 Stripe 客户门户，能查看发票、修改付款方式和关闭续订。服务端按当前钱包可见商品、原套餐换档组、周期和允许名单创建门户配置。换档不补差、不重置当前账期，ByPage 在新价格全额续费后切换权益。Stripe 每份门户配置最多支持 10 个目标 Product。若目标价无效或配置创建失败，记录完整异常并保留管理和取消入口。不要在 Stripe 后台手动修改或删除应用自动生成的门户配置。

账号注销时，先核实这个账号绑定的 ByPage Stripe 客户与本地订单，关闭开放中的 Checkout，再取消尚未终止的订阅。Stripe 故障导致取消结果无法确认时需重试注销。App Store 和 Google Play 订阅由商店管理，用户需要在相应商店取消续费。

## Apple StoreKit 2

1. 在 App Store Connect 完成付费协议、商品审核、地区价格、订阅组和档位设置。一次性积分包使用 Consumable，订阅使用 Auto-Renewable Subscription。后台映射填准确的 product ID。订阅组内可换档关系还须与商店设置一致。
2. 在 App Store Connect 生成 In-App Purchase 密钥。服务端填 `APPLE_STORE_BUNDLE_ID`、数字 `APPLE_STORE_APP_ID`、`APPLE_STORE_ISSUER_ID`、`APPLE_STORE_KEY_ID` 和 `APPLE_STORE_PRIVATE_KEY`。最后一项是完整 .p8 私钥文本，换行允许写为 `\n`。不要用登录 Apple 的密钥替代。
3. 生产、沙箱通知均选择 App Store Server Notifications V2，HTTPS POST 地址为 `/api/billing/webhooks/apple`。服务须能访问 App Store Server API 和 Apple OCSP。信任根是 `payments-apple-roots.ts` 中 Apple PKI 发布的三份公开根证书，证书轮换时需更新。

客户端将本次支付记录的 `paymentId` 作为 `appAccountToken` 传给 StoreKit。服务端验签后再次向 Apple 获取交易，核对证书链、应用、环境、账号、商品、实际价格和币种。通知还验证外层签名、交易及续费签名。只有验单成功后手机才调用 `finish()`。重启用未完成交易补单，恢复购买用 StoreKit 的有效权益和服务器已收交易 ID 作为入口查询 V2 历史。历史记录逐条核对 UUID，避免把同一 Apple 账号的购买发给不同 ByPage 用户。

支持消费型积分包、自动续期订阅、试用、取消续订、宽限期、过期、退款、按比例退款、撤销及退款反转。仅接受正式商店和 Apple Sandbox。家庭共享、企业多席位、Xcode 本地模拟交易、非续期订阅、非消耗型永久商品和退款消费信息自动申报未接入。若历史交易缺少应用账户绑定或可信价格，需在渠道侧排查。

## Google Play Billing

1. 在 Play Console 开通支付，发布与安装包签名和包名对应的测试轨道或正式版本。配置一次性商品、订阅基础方案与地区价格。后台 Android 映射填写纯商品 ID，订阅的基础方案 ID 单独填写。一次购买只支持一个商品、一件，订阅不支持附加项。
2. 在 Google Cloud 启用 Google Play Developer API，并在 Play Console 授予专用服务账号对应应用的订单与财务读取、订单和订阅管理权限。Web 和 worker 都设置 `GOOGLE_PLAY_PACKAGE_NAME=ai.leafread.app`，与 `expo-project.json` 中的 `androidPackage` 一致。配置完整的单行服务账号 JSON `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`。`GOOGLE_PLAY_TOKEN_KEY` 是独立随机的 32 字节密钥，使用 Base64 编码，供服务端保存后续验单必需的 purchase token。跨实例保持一致，轮换前须先迁移已加密令牌。
3. 创建 Pub/Sub 主题，给 Play 通知发布账号授予主题发布权限。在 Play Console 打开实时开发者通知，订阅一次性商品、订阅和作废交易。建立启用 OIDC 身份验证的 **推送** 订阅，使用有封装的 JSON 消息，地址为 `/api/billing/webhooks/google`。给 Pub/Sub 服务代理签发身份令牌的权限。
4. `GOOGLE_PLAY_RTDN_AUDIENCE` 填与推送配置完全一致的 audience，建议使用完整 HTTPS 回调 URL。`GOOGLE_PLAY_RTDN_SERVICE_ACCOUNT` 填推送身份的服务账号邮箱。`GOOGLE_PLAY_RTDN_SUBSCRIPTION` 使用完整的 `projects/项目ID/subscriptions/订阅ID`。代理保留 `Authorization` 请求头。

服务器校验 Google OIDC 签名、受众、已验证的推送邮箱、订阅路径和包名。推送消息只触发重新查询，入账以 `purchases.productsv2` 或 `purchases.subscriptionsv2` 与 `orders.get` 核实的订单为准。手机必须将本次支付记录的 `paymentId` 作为 `obfuscatedAccountId`。订阅以商店当期已成功付款的商品与基础方案发放，延迟换档待实际产生新订单后生效。退款依据 Google 确认的整单或部分退款金额，待确认的支付和退款不提前记账。

钱包事务提交后，服务端调用消耗型商品的 `consume` 或订阅的 `acknowledge`。手机不能同时消耗或确认。中途失败可通过未完成购买、商店通知或恢复入口重试。原生恢复补交当前购买，服务端重查尚未完成的令牌与有效查询窗口内的订阅。已消耗商品的积分依赖同一 ByPage 钱包的服务端记录，商店设备列表不保证返回全部历史消耗品。

## 对账与排查

三个平台先创建 `billing_order` 和 `billing_payment`。Stripe Checkout、PaymentIntent 和订阅 metadata 携带 `byPageOrder` 与 `byPagePayment`。原生购买使用订单支付尝试的 UUID，服务器验证对应的支付记录、账号、平台和商品。续费、换档与原订阅关联，并有独立的新订单、支付和资金流水。绑定同一钱包的历史 UUID 可用于恢复和处理迟到交易，无法用另一钱包的 UUID 认领订单。

通过渠道认证后，`billing_webhook_log` 以网关和事件 ID 去重，记录接收、处理、成功或失败、尝试次数和关联交易号。认证失败的请求不会写入回调表。支付凭证、HTTP 签名和完整通知不写入后台可见字段。Play 令牌单独加密保存供授权的服务器查询。

同一渠道的生产和沙箱交易号分别标记。每个通知、订单、订阅来源和钱包都有唯一约束。付款、退款和积分流水在同一数据库事务里处理。较早的订阅状态不能覆盖较新周期。换账号后不能凭设备本地购买结果转移权益。游客合并时，旧交易 UUID 保留并改指向合并后的同一钱包。

商店地区价按 Apple 或 Google 返回的成交币种与实际金额核算。后台默认价仅用于渠道配置，不能伪造实际成交金额。保留停售商品的映射以处理续费、补单与退款。账单发生问题时，请先在受保护的服务端日志按请求 ID、事件 ID 和订单号定位，再由支付渠道重发原通知，或从原账号发起恢复。不得凭客户端成功页面手动标记收款。退款在各支付渠道发起。

参考 [Apple 服务端库](https://github.com/apple/app-store-server-library-node)、[Apple PKI](https://www.apple.com/certificateauthority/)、[Google Play 订单](https://developers.google.com/android-publisher/api-ref/rest/v3/orders)、[实时通知](https://developer.android.com/google/play/billing/rtdn-reference)、[Pub/Sub 推送认证](https://docs.cloud.google.com/pubsub/docs/authenticate-push-subscriptions)、[Stripe 订阅回调](https://docs.stripe.com/billing/subscriptions/webhooks) 和 [Stripe 客户门户配置](https://docs.stripe.com/api/customer_portal/configurations/create)。

## 自动补单

Web 和 worker 使用相同的支付凭据、数据库、Play 令牌密钥及账务配置。关闭新销售后仍核实已付款订单、续费和退款，沙箱名单仍生效。缺少凭据时无法主动查询。

- Stripe 密钥还需允许读取 Events。按时段拉取 Checkout、账单、订阅及退款事件，重新读取付款与实际退款。通过原 Checkout 或续费对应的 PaymentIntent 回查，补查此后已付账单。会话创建响应丢失时，须同时匹配客户、本地订单、支付号和报价。
- App Store Server API 需允许查询通知历史、交易详情和订阅状态。按时段读取历史并验签，单笔核对原交易和当前订阅。同一订阅的历史中间期可通过通知历史或原账号恢复补齐。
- Google Play 需允许读取 Voided Purchases。按时段检查作废交易，按订单和已绑定令牌复核金额、退款及仍可查询的订阅。作废列表无法枚举所有新购买。未收到客户端凭证、实时通知且从未绑定令牌的新单，需原账号恢复购买或重发通知。

渠道历史受各平台保留窗口限制。出现长期中断时需结合原始订单、渠道记录和用户恢复结果核查。只凭本地订单号、商品、金额或购买时间无法发货。

原生验单在 `billing_store_evidence` 保存待处理凭证。Apple 仅保留交易号及必要的通知信息，Play 令牌使用 `GOOGLE_PLAY_TOKEN_KEY` 加密。订单号只用于定位，最终归属依据商店核实的支付 UUID 和钱包。队列只传任务标识。验单、发货或 Play 确认中断后，worker 可按凭证 ID 重试。成功后移除待处理表中的令牌副本，已绑定的加密令牌保留供回查。已拒绝的凭证不会自动授额。
