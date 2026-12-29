'use client';

import { SUPPORT_EMAIL, SUPPORT_MAILTO } from '@/lib/contact';

import Link from 'next/link';
import { BookOpen, Mail, Globe2, ShieldCheck, FileText } from 'lucide-react';
import { useI18n } from '@/lib/i18n/provider';
import { LibraryShell, PageHeading } from './library-ui';

export function LegalPage({ kind }: { kind: 'privacy' | 'terms' }) {
  const { t, locale } = useI18n();
  const isZh = locale.startsWith('zh');
  const isPrivacy = kind === 'privacy';

  return (
    <LibraryShell hideNavigation>
      <main className="profile-page">
        <PageHeading
          title={
            isPrivacy
              ? isZh
                ? '隐私政策'
                : 'Privacy Policy'
              : isZh
                ? '服务条款'
                : 'Terms of Service'
          }
          back="/me"
        />

        <div className="mb-5 flex gap-2 rounded-full bg-white p-1.5 text-sm">
          <Link
            href="/privacy"
            className={`flex flex-1 items-center justify-center gap-2 rounded-full py-2.5 text-center transition-colors ${
              isPrivacy
                ? 'bg-primary text-white font-medium'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <ShieldCheck size={16} />
            {isZh ? '隐私政策' : 'Privacy Policy'}
          </Link>
          <Link
            href="/terms"
            className={`flex flex-1 items-center justify-center gap-2 rounded-full py-2.5 text-center transition-colors ${
              !isPrivacy
                ? 'bg-primary text-white font-medium'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <FileText size={16} />
            {isZh ? '服务条款' : 'Terms of Service'}
          </Link>
        </div>

        <div className="settings-form-card space-y-6 text-sm leading-8 text-muted-foreground">
          {isPrivacy ? (
            isZh ? (
              <>
                <div>
                  <h2 className="mb-2 text-base font-semibold text-foreground">
                    1. 本地优先的数据存储
                  </h2>
                  <p>
                    {t('ByPage · 逐页')} 采用本地优先（Local-First）架构。你导入的无 DRM EPUB、UTF-8
                    TXT 与 PDF
                    书籍在浏览器本地完成解析，原始电子书文件不会上传至服务器。提取的正文、阅读位置、划线、想法笔记、自动译文与对话记录默认保存在当前浏览器的
                    IndexedDB 与 localStorage 中。
                  </p>
                </div>
                <div>
                  <h2 className="mb-2 text-base font-semibold text-foreground">
                    2. 账号登录与云端同步
                  </h2>
                  <p>
                    你可以始终以游客身份在本地阅读。使用 Apple 或 Google
                    登录时，我们会读取服务商提供的昵称、头像和已验证的邮箱，用于识别账号。选择邮箱登录或绑定邮箱时，我们通过
                    Resend 向该地址发送一次性验证码，并使用邮箱和 IP
                    地址进行发送频率限制。登录后，已解析的书籍文本、封面、书架状态、阅读进度、笔记、已完成对话与译文缓存会在你的设备与所部署的
                    PostgreSQL 数据库之间同步。游客书库保持独立，除非你主动选择导入。
                  </p>
                </div>
                <div>
                  <h2 className="mb-2 text-base font-semibold text-foreground">
                    3. AI 模型服务与密钥安全
                  </h2>
                  <p>
                    登录后打开书籍时，提取的整本正文与书名、源语言等必要元数据会上传为服务端翻译任务，并分批发送给模型处理。服务端保存翻译进度和已完成译文，设备读取并缓存译文供阅读。切回原文、离开阅读器或将
                    App
                    切至后台后，任务仍会继续；再次打开书籍即可读取最新进度。此流程不会自动开启书库同步。插图、封面、PDF
                    原文件、笔记与书签不作为翻译任务的上传内容。登录后，你可以直接使用 LeafRead
                    提供的翻译与伴读服务，无需填写 API
                    Key。使用伴读功能时，选中的段落、参考原文、书名、问题与近期对话会通过 LeafRead
                    服务器发送到 OpenRouter 及所选模型提供商处理，适用其隐私政策。平台 Key
                    仅保存在服务器 Secret
                    中，不发送到手机或浏览器。翻译批次的请求与响应、完整异常及上游错误响应保存在受访问控制保护的服务端日志中，用于排障。
                  </p>
                  <p className="mt-2">
                    在互动小说中，你的选择和输入会发送给 AI
                    模型服务，故事进展和分支会在服务器上自动保存。 确认 AI
                    续写后，我们会将书名、章节信息、从本章开头到所选段落的原文及你的要求发送给模型服务。
                    服务器会保存这些内容、阅读位置标识、生成的文字和分支，以便你继续创作。续写不会修改原书。
                  </p>
                </div>
                <div>
                  <h2 className="mb-2 text-base font-semibold text-foreground">
                    4. 诊断、可选统计与数据自主权
                  </h2>
                  <p>
                    本应用不含广告。浏览器的本地诊断记录只保存在当前页面的内存中。部署者可配置
                    PostHog 匿名统计。只有你在“设置 →
                    诊断与隐私”主动开启后，浏览器才会发送操作类型、耗时和错误类别。
                    统计不含账号、书名、正文、笔记、问题、密钥、完整网址或搜索词，不创建用户画像或录屏。你可随时关闭统计，浏览器的
                    DNT/GPC 隐私信号也会阻止发送。
                  </p>
                  <p className="mt-2">
                    使用在线功能时，服务器会记录 API
                    请求类别、状态和耗时。根据客户端提供的信息，还可能记录平台、应用版本、构建号、更新标识、系统版本、设备型号、语言及随机生成的会话和请求标识。
                    每次安装会生成独立的随机标识，网页端保存在本站浏览器存储中。App 还会在可用时发送
                    iOS 供应商标识（IDFV）或 Android
                    ID。登录后，服务器会把经验证的账号标识与安装实例关联，记录登录、退出和最近活跃时间，用于排障和分析服务性能。
                    Cloudflare 根据 IP
                    地址估算位置，服务器可能记录所在洲、国家或地区、区域名称及代码、城市、都会区代码、邮编、时区和大致经纬度。
                    此过程不使用 GPS，也不需要定位权限。
                  </p>
                  <p className="mt-2">
                    我们通过服务端日志和请求链路排查故障、分析性能。这些数据由 Google Cloud
                    托管，并受访问权限控制。
                    排障日志保留完整异常、原因链和上游错误响应。这些运维记录独立于可选统计。
                  </p>
                  <p className="mt-2">
                    你可以随时在“我 → 数据与备份”中导出完整阅读备份（JSON）或将笔记导出为
                    Markdown，也可随时清除浏览器本地存储或退出登录设备。
                  </p>
                </div>
              </>
            ) : (
              <>
                <div>
                  <h2 className="mb-2 text-base font-semibold text-foreground">
                    1. Local-First Data Storage
                  </h2>
                  <p>
                    {t('ByPage · 逐页')} is built on a local-first architecture. DRM-free EPUB,
                    UTF-8 TXT and PDF files you import are parsed directly in your browser; raw
                    ebook files are not uploaded to our servers. Extracted text, reading positions,
                    highlights, notes, translations, and conversations are stored locally in your
                    browser’s IndexedDB and localStorage by default.
                  </p>
                </div>
                <div>
                  <h2 className="mb-2 text-base font-semibold text-foreground">
                    2. Accounts & Cloud Synchronization
                  </h2>
                  <p>
                    You may read locally as a guest at any time. When you sign in with Apple or
                    Google, we use the name, photo and verified email address provided to identify
                    your account. When you sign in with email or link an address, we use Resend to
                    deliver a one-time code and use your email and IP address to limit requests. For
                    signed-in accounts, parsed book text, covers, shelf state, reading positions,
                    notes, completed AI turns, and translations synchronize across your devices.
                    Your guest library remains separate unless you explicitly import it.
                  </p>
                </div>
                <div>
                  <h2 className="mb-2 text-base font-semibold text-foreground">
                    3. AI Providers & API Key Security
                  </h2>
                  <p>
                    Opening a book while signed in uploads its extracted text and necessary
                    metadata, such as its title and source language, as a server translation job.
                    The server sends text to the model in batches and saves completed translations
                    and progress. Your device fetches and caches the results for reading. The job
                    continues when you select Original, leave the reader or background the app;
                    returning retrieves the latest progress. This does not automatically enable
                    library sync. Images, covers, original PDF files, notes and bookmarks are
                    excluded from translation uploads. Signed-in readers can use LeafRead
                    translation and reading assistance without supplying an API key. For reading
                    assistance, selected passages, reference text, book titles, questions and recent
                    conversations are sent through LeafRead servers to OpenRouter and the selected
                    model provider. Their privacy policies apply. Platform credentials remain in
                    server Secrets and are never sent to your device. Translation batch requests and
                    responses, complete exceptions and upstream error responses are retained in
                    access-controlled server logs for troubleshooting.
                  </p>
                  <p className="mt-2">
                    In interactive fiction, we send your choices and input to the AI service and
                    automatically save your progress and story branches on the server. When you
                    confirm an AI continuation, we send the book title, chapter details, original
                    text from the start of the chapter through the chosen paragraph and your
                    instructions to the model service. The server saves this material, source
                    location identifiers, generated text and branches so you can continue later.
                    Your original book stays unchanged.
                  </p>
                </div>
                <div>
                  <h2 className="mb-2 text-base font-semibold text-foreground">
                    4. Diagnostics, Optional Analytics & Data Portability
                  </h2>
                  <p>
                    LeafRead has no advertising. Local browser diagnostics stay in page memory.
                    Deployments may configure anonymous PostHog analytics, sent only after you opt
                    in under Settings → Diagnostics & privacy. Events contain action types, timings
                    and error categories, excluding accounts, book titles, text, notes, questions,
                    keys, full URLs and search terms. No person profiles or session recordings are
                    created. You may turn analytics off at any time. Browser DNT/GPC signals also
                    block analytics.
                  </p>
                  <p className="mt-2">
                    When you use online features, the server records the API request category,
                    status and duration. It may also record the platform, app version, build number,
                    update ID, OS version, device model, language and randomly generated session and
                    request IDs. Each installation gets a random ID, stored in site storage on the
                    web. When available, the app also sends the iOS identifier for vendor (IDFV) or
                    Android ID. After sign-in, the server links the verified account ID to the
                    installation and records sign-in, sign-out and last activity times for
                    troubleshooting and performance analysis. Cloudflare estimates your location
                    from your IP address. The server may record the continent, country or territory,
                    region and region code, city, metro code, postal code, time zone and approximate
                    latitude and longitude. This does not use GPS or require location permission.
                  </p>
                  <p className="mt-2">
                    We use access-controlled server logs and request traces hosted on Google Cloud
                    to troubleshoot problems and analyze performance. Logs retain complete
                    exceptions, cause chains and upstream error responses. These operational records
                    are separate from optional analytics.
                  </p>
                  <p className="mt-2">
                    You can export your books, notes, and reading progress at any time under Me →
                    Data & backups, export notes as Markdown, or revoke active device sessions under
                    Account & security.
                  </p>
                </div>
              </>
            )
          ) : isZh ? (
            <>
              <div>
                <h2 className="mb-2 text-base font-semibold text-foreground">
                  1. 服务说明与合理使用
                </h2>
                <p>
                  欢迎使用 {t('ByPage · 逐页')}
                  （官方网站：leafread.ai）。本服务为你提供多语言电子书阅读、双语对照及基于原文引用的
                  AI 伴读工具。请仅导入你拥有合法阅读权限且无数字版权管理（DRM）限制的 EPUB、UTF-8
                  TXT 或 PDF 文件，切勿利用本工具规避版权保护或进行非法传播。
                </p>
              </div>
              <div>
                <h2 className="mb-2 text-base font-semibold text-foreground">
                  2. 用户内容与知识产权
                </h2>
                <p>
                  你导入的书籍、撰写的划线与想法笔记均归你本人或原著作权人所有。书城内置的原创短文与示例内容采用
                  MIT 许可证提供。LeafRead 品牌、界面设计与软件源代码受相关著作权与开源许可保护（©
                  2026 LeafRead）。
                </p>
              </div>
              <div>
                <h2 className="mb-2 text-base font-semibold text-foreground">
                  3. AI 生成内容免责声明
                </h2>
                <p>
                  自动译文与 AI
                  伴读回答由所连接的语言模型实时生成，仅供阅读参考。即便回答中包含可点击的段落引用编号，也不代表所引原文必然能够推导出模型的结论。请始终以书籍原文为准，自行核对与判断。
                </p>
              </div>
              <div>
                <h2 className="mb-2 text-base font-semibold text-foreground">
                  4. 数据备份与服务变更
                </h2>
                <p>
                  鉴于浏览器本地存储可能因清理缓存或更换设备而丢失，请妥善保留原始电子书文件并定期使用“数据与备份”功能导出备份。在法律允许的范围内，本服务按“现状（AS
                  IS）”提供，不对因第三方模型服务中断、网络故障或未备份本地数据造成的内容损失承担责任。
                </p>
              </div>
            </>
          ) : (
            <>
              <div>
                <h2 className="mb-2 text-base font-semibold text-foreground">
                  1. Service Overview & Acceptable Use
                </h2>
                <p>
                  Welcome to {t('ByPage · 逐页')} (official website: leafread.ai). LeafRead provides
                  multilingual ebook reading, bilingual comparison, and source-grounded AI reading
                  companionship. You agree to import only DRM-free EPUB, UTF-8 TXT or PDF files that
                  you have the legal right to read, and not to use the service to bypass
                  technological protection measures or infringe copyright.
                </p>
              </div>
              <div>
                <h2 className="mb-2 text-base font-semibold text-foreground">
                  2. Your Content & Intellectual Property
                </h2>
                <p>
                  Books you import and notes or highlights you create remain yours or their
                  respective copyright holders’. Built-in sample essays are original works provided
                  under the MIT License. The LeafRead name, interface design, and software are
                  protected by copyright and applicable open-source licenses (© 2026 LeafRead).
                </p>
              </div>
              <div>
                <h2 className="mb-2 text-base font-semibold text-foreground">
                  3. AI-Generated Content Disclaimer
                </h2>
                <p>
                  Translations and AI companion responses are generated by language models and may
                  contain inaccuracies or omissions. The presence of a clickable passage citation
                  verifies only that the passage exists in the book, not that it entails the model’s
                  claim. Always verify important information against the original text.
                </p>
              </div>
              <div>
                <h2 className="mb-2 text-base font-semibold text-foreground">
                  4. Backups & Limitation of Liability
                </h2>
                <p>
                  Because browser storage can be cleared by device or browser actions, please keep
                  your original ebook files and regularly export backups from Me → Data & backups.
                  To the maximum extent permitted by law, LeafRead is provided “AS IS” without
                  warranties of any kind.
                </p>
              </div>
            </>
          )}

          {isPrivacy && (
            <div>
              <h2 className="mb-2 text-base font-semibold text-foreground">
                {isZh
                  ? '5. 可选的积分、购买与订阅'
                  : '5. Optional credits, purchases and subscriptions'}
              </h2>
              {isZh ? (
                <p>
                  开启积分功能时，我们按账号或游客标识记录余额、积分流水、计费用量、任务和邀请奖励。
                  开启付费并使用购买、订阅或恢复功能时，网页支付由 Stripe 处理，iOS 和 Android
                  支付分别由 Apple App Store 和 Google Play
                  处理。我们使用购买账号标识、商品和订单标识、
                  交易凭证、金额、币种和订阅状态核实付款、发放权益、处理退款及恢复购买。
                  我们不接收完整银行卡号。注销前请在原购买渠道取消续订，注销账号不会自动取消商店订阅。
                </p>
              ) : (
                <p>
                  When credits are enabled, we record your balance, credit activity, metered usage,
                  tasks and referral rewards under your account or guest ID. When paid features are
                  enabled and you buy, subscribe or restore a purchase, Stripe handles web payments.
                  The Apple App Store and Google Play process payments on iOS and Android
                  respectively. We use billing account, product and order IDs, transaction receipts,
                  amounts, currencies and subscription status to verify payments, grant benefits,
                  handle refunds and restore purchases. We do not receive full card numbers. Cancel
                  renewal where you purchased the subscription before deleting your account. Account
                  deletion does not cancel store subscriptions.
                </p>
              )}
            </div>
          )}

          {isPrivacy && (
            <div>
              <h2 className="mb-2 text-base font-semibold text-foreground">
                {isZh ? '6. 消息与通知' : '6. Messages and notifications'}
              </h2>
              <p>
                {isZh
                  ? '登录后，我们会根据你的消息偏好、语言、时区、设备平台、最近阅读、置顶、互动小说、AI 续写和购买等操作安排站内信与提醒，并记录投递、打开和后续操作以评估通知效果。开启浏览器推送后，我们会保存该浏览器的订阅地址、订阅公钥和设备安装标识，通过浏览器提供商投递。开启邮件通知后，我们会使用账号邮箱发送消息。通知可能显示在锁屏上。你可以在通知中心关闭预览、调整接收类别或取消订阅。'
                  : 'When you sign in, we use your preferences, language, time zone, platform and recent activity such as reading, pinning books, interactive fiction, AI continuations and purchases to schedule messages and reminders. We record delivery, opens and follow-up actions to measure their effectiveness. If you enable browser notifications, we store the subscription endpoint, subscription keys and installation ID for delivery through your browser provider. If you opt into email, we send notifications to your account email address. Previews may appear on your lock screen. Manage previews, categories and subscriptions in Notifications.'}
              </p>
              <Link className="text-primary hover:underline" href="/me/notifications?settings=1">
                {t('通知偏好')}
              </Link>
            </div>
          )}

          <div className="space-y-3 border-t pt-5 text-xs">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <a
                href="https://leafread.ai"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-primary hover:underline"
              >
                <Globe2 size={14} />
                leafread.ai
              </a>
              <a
                href={SUPPORT_MAILTO}
                className="inline-flex items-center gap-1.5 text-primary hover:underline"
              >
                <Mail size={14} />
                {SUPPORT_EMAIL}
              </a>
              <Link
                href="/me/about"
                className="inline-flex items-center gap-1.5 text-primary hover:underline"
              >
                <BookOpen size={14} />
                {t('关于 ByPage · 逐页')}
              </Link>
            </div>
            <p className="text-muted-foreground/80">© 2026 LeafRead. All rights reserved.</p>
          </div>
        </div>
      </main>
    </LibraryShell>
  );
}
