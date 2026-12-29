import { appName } from '../i18n';
export const supportUrl = 'https://leafread.ai/bypage/support.html';
export const privacyUpdated = '2026-12-30';

export const privacyContent = {
  'zh-CN': [
    [
      '适用范围',
      '本政策适用于 UTOPIX, LLC 发布的叶子阅读 iOS 应用和 LIF Android 应用。基础阅读无需账号。App 使用 leafread.ai 官方服务提供账号、在线 AI 与可选书库同步，不支持自定义服务器。仅登录不会上传本机书籍或笔记；登录后打开需要翻译的书籍会按下述流程上传正文。本机诊断报告不会自动上传。',
    ],
    [
      '本机阅读数据',
      `你通过系统文件选择器或“在 ${appName('zh-CN')} 中打开”选择的 EPUB、PDF、TXT 和阅读包在设备上解析。正文、插图、阅读进度、书签、笔记、保存的译文与对话存储在应用的本机数据库中。PDF 原页副本保存在应用私有目录，并排除在设备备份之外。其他本机数据可能随你的 iOS 设备备份设置备份。Android 版关闭了应用自动备份。PDF 文字识别在设备上完成；朗读使用系统语音能力。`,
    ],
    [
      '官方账号与在线服务',
      'App 连接 leafread.ai 官方服务以检查功能可用性和登录状态，该服务会接收连接请求及通常的网络信息，例如 IP 地址。你可选择 Apple 或 Google 登录。若邮箱登录或邮箱绑定功能已开放，在你使用相应功能时，我们会通过 Resend 向你提供的邮箱发送一次性验证码，并使用邮箱和 IP 地址限制发送频率。Apple 提供姓名和邮箱（可选择隐藏邮箱）；Google 提供姓名、邮箱及头像。我们不会获取你的 Apple 或 Google 密码。为在注销时撤销 Apple 授权，服务器加密保存 Apple 刷新令牌，仅用于身份授权管理。登录后，服务可向 App 提供姓名、邮箱、用户标识及会话信息；iOS 登录凭据保存在系统钥匙串中。Android 的 Apple 和 Google 授权通过系统浏览器完成，应用凭据使用 Android Keystore 中的密钥加密后保存在本机。登录后打开源语言与目标语言不同的书籍时，App 会将全书正文和必要书籍信息上传到官方服务器，创建或复用持久翻译任务。服务器在后台将正文分批发送给配置的模型提供方，并保存翻译进度和已完成的译文。离开阅读页、锁屏或切回原文不会停止后台翻译；重新打开书籍时，App 会读取本机已有译文并更新服务器进度和结果，已获取的译文也会保存在本机。提问时会发送问题和相关原文、对话上下文。插图、PDF 原文件、笔记和书签不会随翻译请求发送，书库同步也不会因此自动开启。你可以不登录而继续本机阅读。',
    ],
    [
      '互动小说',
      '开始互动小说后，服务器会按账号或游客身份保存你的选择、自由输入的行动、生成的故事和分支。服务器会将生成下一段所需的故事上下文和行动发送给模型提供方。',
    ],
    [
      '可选的 AI 续写',
      '点开续写时，App 读取你当前身份下的续写记录。只有确认新建续写后，App 才会为续写发送书名、章节信息、阅读位置、本章开头至当前段的原文和你的要求。服务器会将生成所需的上下文发送给模型提供方，并按账号或游客身份保存原文片段、输入、续写结果和分支。续写不会改动原书，也不会开启书库同步。删除本机书籍不会清除服务器上的续写记录。',
    ],
    [
      '消息中心与可选通知',
      '登录后，服务器会使用随机安装标识、平台、语言、时区和接收偏好管理消息，并记录登录、访问、阅读、加入书架、阅读互动小说、打开续写记录，以及消息送达、已读和打开等事件，用于安排提醒和统计效果。通知事件不会上传本机书籍正文、笔记或私人书名。仅在系统允许且开启推送时登记设备令牌，通过 Apple、Google 和 Expo 投递通知。你可在“我”中的“消息中心”选择通知类别、关闭预览、推送或邮件，也可在系统设置中撤销通知权限。退出时会尝试解除设备绑定，离线时会在重新联网并打开 App 后重试。',
    ],
    [
      '可选的账号书库',
      '如果你单独开启书库同步并进入账号书库，该书库中的书籍正文和支持的插图、阅读进度、笔记与书签会与官方服务同步，并可能在后台切换回前台或本机内容变更后继续同步。账号书库与本机书库分开保存；只有你明确选择复制的本机书籍才会进入账号书库。保存的译文、AI 对话历史、阅读设置以及保留的 PDF 原文件不通过书库同步上传。返回本机书库会停止当前账号书库的自动同步，但不会删除服务端已有副本；删除服务端数据请使用账号管理或删除功能。',
    ],
    [
      '可选的积分、购买与订阅',
      '开启积分功能时，服务器会按账号或游客标识记录余额、积分收支、任务和邀请奖励，以及相关功能的计费用量。开启付费并使用购买或恢复功能时，iOS 通过 Apple App Store、Android 通过 Google Play 处理付款。App 使用独立的购买账号标识，向服务器提交商品和订单标识、签名交易或购买令牌，用于核实付款、发放权益、处理续订与退款和恢复购买。服务器会记录金额、币种、订单和订阅状态。我们不接收完整银行卡号。游客购买仅在你确认后关联到登录账号，故事和续写存档仍属于游客。注销账号前，请在原购买渠道取消自动续订，注销账号不会自动取消商店订阅。',
    ],
    [
      '本机诊断、分享与客服',
      'App 的操作类别、耗时、结果等诊断保存在本机，不含书籍正文、笔记、搜索词或密钥，不会自动上传。导出阅读包、笔记或诊断会打开系统分享面板，只有你选定的接收方获得文件。联系客服时，你主动发送的邮箱、消息和附件将用于处理请求；不要发送密码或 API Key。客服信息保留至处理所需期间，之后可联系支持邮箱请求删除。',
    ],
    [
      '在线服务运维',
      '使用在线功能时，服务器会记录 API 请求类别、状态和耗时。根据客户端提供的信息，还可能记录平台、应用版本、构建号、更新标识、系统版本、设备型号、语言及随机生成的会话和请求标识。每次安装会生成独立的随机标识，网页端保存在本站浏览器存储中。App 还会在可用时发送 iOS 供应商标识（IDFV）或 Android ID。登录后，服务器会把经验证的账号标识与安装实例关联，记录登录、退出和最近活跃时间，用于排障和分析服务性能。Cloudflare 根据 IP 地址估算位置，服务器可能记录所在洲、国家或地区、区域名称及代码、城市、都会区代码、邮编、时区和大致经纬度。此过程不使用 GPS，也不需要定位权限。我们通过服务端日志和请求链路排查故障、分析性能。这些数据由 Google Cloud 托管，并受访问权限控制。这些记录独立于本机诊断和内测版的使用统计。',
    ],
    [
      '广告归因与跟踪授权',
      '我们使用 AppsFlyer 衡量其他 App 和网站投放的广告带来了哪些安装、互动和购买。iOS 端只有在你通过 Apple 的 App 跟踪透明度（ATT）请求允许跟踪后，才会启动 AppsFlyer、允许读取广告标识符（IDFA）和回传用户级事件。拒绝、受限或尚未选择时，广告归因只使用 Apple 的 SKAdNetwork 汇总报告。你可以随时在“设置 → 隐私与安全性 → 跟踪”中撤回授权。拒绝不影响阅读、AI 或购买。Android 端可在系统广告设置中重置或删除广告 ID。\n\n启用归因后，AppsFlyer 可能处理广告标识符、设备和网络信息、安装与启动信息。我们的服务器根据安装记录保存适用的授权状态、AppsFlyer 安装标识、来源渠道及广告活动信息。我们可能向 AppsFlyer 回传注册、公开故事的浏览和互动里程碑、付费页展示、积分消费、下单、购买、订阅、续费与退款信息，包括商品和交易标识、金额、币种及 Android 登录账号的内部标识。我们不会为广告归因发送私人书籍、正文、笔记、AI 对话或邮箱。撤回授权后，App 在下次联网同步时通知服务器停止该安装的用户级回传并清除其归因绑定。',
    ],
    [
      '保留、删除和撤回',
      '你可以在书籍菜单移除本机书籍及关联内容，删除单条笔记，或导出阅读包进行备份。退出已连接的账号会移除本机凭据并尝试撤销服务端会话；请在卸载前退出账号，Keychain 凭据可能不会随卸载清除。在 Android 版退出不会退出系统浏览器中的账号。卸载应用可清除应用私有目录中的数据，你自行保存或分享的备份需另行删除。在 App 的“我 → 账号管理 → 注销账号”可永久删除云端资料、书库、笔记、书签、译文、对话、互动小说和续写存档及 AI 配置，并撤销所有登录及 Apple 授权。本设备的账号书库缓存也会清除；本机书库和单独导出的备份保留。其他设备的离线缓存需要在对应设备清除；模型提供方依法或依其服务政策留存的请求记录可联系支持协助处理。',
    ],
    [
      '隐私承诺与联系',
      `${appName('zh-CN')}不展示第三方广告，也不出售阅读数据。内测版使用 PostHog 记录应用内页面访问、操作事件和会话回放，发送到 leaf.leafread.ai。回放可能包含屏幕上显示的书籍、笔记和输入内容，遮挡和采样由内测项目设置控制。正式版不启用此功能。我们不要求通讯录、定位、相册或麦克风权限来阅读。政策更新会在此页面显示日期。隐私问题与删除请求请联系 leafread-support@googlegroups.com。`,
    ],
  ],
  en: [
    [
      'Scope',
      'This policy covers LeafRead for iOS and LIF for Android published by UTOPIX, LLC. Basic reading requires no account. The app uses the official leafread.ai service for accounts, online AI and optional library sync. Custom servers are not supported. Signing in alone does not upload device books or notes. Opening a book that needs translation after sign-in uploads its text as described below. On-device diagnostic reports are not uploaded automatically.',
    ],
    [
      'Reading data on your device',
      `EPUB, PDF, TXT and reading packs you select through the system document picker or Open in ${appName('en')} are parsed on your device. Text, illustrations, positions, bookmarks, notes, saved translations and conversations are stored in the app’s local database. Retained original PDFs are stored in the private app directory and excluded from device backups. Other local data may be backed up according to your iOS settings. Android app backup is disabled. PDF text recognition runs on-device; read aloud uses system speech capabilities.`,
    ],
    [
      'Official account and online services',
      'The app connects to the official leafread.ai service to check feature availability and sign-in status. The service receives connection requests and ordinary network information such as your IP address. You can sign in with Apple or Google. If you use email sign-in or email linking when available, we use Resend to deliver a one-time code. We use your email and IP address to limit requests. Apple provides your name and email, with Hide My Email available; Google provides your name, email and profile image. We never receive your Apple or Google password. The server encrypts and stores Apple refresh tokens solely for identity authorization management, including revocation when you delete your account. After sign-in, it may provide the app with your name, email, user identifier and session information; iOS stores credentials in Keychain. On Android the system browser handles Apple and Google authorization and a key in Android Keystore protects the app’s locally stored session. After sign-in, opening a book whose source language differs from the target language uploads the full book text and necessary book details to the official server to create or reuse a persistent translation task. A server worker sends the text in batches to the configured model provider and saves translation progress and completed translations. Translation continues in the background when you leave the reader, lock the phone or return to original-text mode. When you reopen the book, the app reads existing local translations and refreshes progress and results from the server. Downloaded translations are also saved on your device. Asking a question sends the question and relevant passages and conversation context. Images, original PDF files, notes and bookmarks are not sent with translation requests, and library sync is not automatically enabled. You can continue local reading without signing in.',
    ],
    [
      'Interactive fiction',
      'When you start an interactive story, the server stores your choices, custom actions, generated text and branches under your account or guest ID. It sends the relevant story context and actions to the model provider to generate the next passage.',
    ],
    [
      'Optional AI continuations',
      'Opening this tool loads the saves for your current identity. Only when you confirm a new continuation does the app send the title, chapter details, reading position, original text from the start of the chapter through the current paragraph and your direction for this feature. The server sends relevant context to the model provider and saves the excerpt, your input, generated passages and branches under your account or guest ID. This leaves the book unchanged and does not turn on library sync. Removing a local book does not erase these server saves.',
    ],
    [
      'Inbox and optional notifications',
      'When signed in, we use a random installation ID, platform, language, time zone and preferences to manage messages. We record sign-ins, visits, reading, adding books, reading interactive stories, opening continuations and delivery, read and open events for reminders and measurement. Notification events exclude private book titles, text and notes. With system permission and push enabled, we register device tokens for delivery through Apple, Google and Expo. In Me → Inbox, choose categories or disable previews, push or email. You can revoke permission in system settings. Signing out attempts to unregister the device. If offline, we retry when you open the app online.',
    ],
    [
      'Optional account library',
      'If you enable library synchronization and open your account library, its book text and supported illustrations, reading positions, notes and bookmarks are synchronized with the official service. Synchronization may continue when you return to the foreground or edit library content. Account and device libraries are stored separately; device books enter the account library only when you explicitly copy them. Saved translations, AI conversation history, reading preferences and retained original PDF files are not uploaded through library synchronization. Returning to the device library stops automatic synchronization of the current account library without deleting existing server copies. Use account-management or deletion features to remove server data.',
    ],
    [
      'Optional credits, purchases and subscriptions',
      'When credits are enabled, the server records your balance, credit activity, metered usage, tasks and referral rewards under your account or guest ID. When paid features are enabled and you buy or restore a purchase, the Apple App Store handles iOS payments and Google Play handles Android payments. The app sends a separate billing account ID, product and order IDs, and a signed transaction or purchase token to the server. We use these details to verify payments, grant benefits, process renewals and refunds, and restore purchases. We record the amount, currency, order and subscription status. We do not receive full card numbers. You must confirm before linking guest purchases to an account. Story saves and continuations stay with the guest identity. Before deleting your account, cancel automatic renewal in the original store. Deleting your account does not cancel store subscriptions.',
    ],
    [
      'On-device diagnostics, sharing and support',
      'Operation categories, timings and results stay on-device. Diagnostics exclude book text, notes, searches and keys and are never uploaded automatically. Exporting reading packs, notes or diagnostics opens the system share sheet; only recipients you choose receive the files. If you contact support, the email address, messages and attachments you send are used to handle your request. Do not send passwords or API keys. Support correspondence is retained as needed to resolve your request; contact support to request deletion.',
    ],
    [
      'Online service operations',
      'When you use online features, the server records the API request category, status and duration. It may also record the platform, app version, build number, update ID, OS version, device model, language and randomly generated session and request IDs. Each installation gets a random ID, stored in site storage on the web. When available, the app also sends the iOS identifier for vendor (IDFV) or Android ID. After sign-in, the server links the verified account ID to the installation and records sign-in, sign-out and last activity times for troubleshooting and performance analysis. Cloudflare estimates your location from your IP address. The server may record the continent, country or territory, region and region code, city, metro code, postal code, time zone and approximate latitude and longitude. This does not use GPS or require location permission. We use access-controlled server logs and request traces hosted on Google Cloud to troubleshoot problems and analyze performance. These records are separate from on-device diagnostics and preview analytics.',
    ],
    [
      'Ad attribution and tracking permission',
      'We use AppsFlyer to measure installs, interactions and purchases resulting from ads in other apps and websites. On iOS, we start AppsFlyer, allow access to the advertising identifier (IDFA) and send user-level events only after you grant permission in Apple’s App Tracking Transparency (ATT) prompt. If you decline, have not decided or are restricted, ad attribution uses only Apple’s aggregate SKAdNetwork reporting. You can withdraw permission in Settings → Privacy & Security → Tracking. Declining does not affect reading, AI or purchases. On Android, you can reset or delete the advertising ID in system ad settings.\n\nWhen enabled, AppsFlyer may process advertising identifiers, device and network information, installs and app launches. Our servers store the applicable permission status, AppsFlyer ID, media source and campaign information with the installation. We may report registration, public story views and interaction milestones, paywall views, credits spent, checkout, purchases, subscriptions, renewals and refunds to AppsFlyer. These events may include product and transaction IDs, amounts, currencies and an internal user ID for signed-in Android users. We do not send private books, reading passages, notes, AI conversations or email addresses for ad attribution. After you withdraw permission, the app notifies our servers at the next online sync to stop user-level reporting and clear the attribution link for this installation.',
    ],
    [
      'Retention, deletion and withdrawal',
      'Use a book’s menu to remove its local data and associated content, delete individual notes, or export a reading pack for backup. Signing out removes local credentials and attempts to revoke the server session. On iOS, sign out before uninstalling because Keychain credentials may survive app removal. On Android, signing out of the app leaves the system browser session intact. Uninstalling clears private app files. Delete separately saved backups yourself. Use Me → Account → Delete account in the app to permanently delete your cloud profile, library, notes, bookmarks, translations, conversations, story saves, saved continuations and AI settings, and revoke all sessions and Apple authorization. The account library cache on this device is also cleared; device-library books and separately exported backups remain. Offline caches on other devices must be cleared on those devices. Contact support for assistance with request records retained by model providers under their policies or legal obligations.',
    ],
    [
      'Privacy choices and contact',
      `${appName('en')} does not display third-party ads or sell reading data. Internal preview builds use PostHog for screen views, interaction events and session replay through leaf.leafread.ai. Replays may include visible books, notes and input. The preview project controls masking and sampling. Public builds disable this feature. Reading does not require Contacts, Location, Photos or Microphone permission. Policy updates are dated on this page. For privacy questions and deletion requests, contact leafread-support@googlegroups.com.`,
    ],
  ],
} as const;
