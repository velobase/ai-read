# AppsFlyer 广告归因

## 配置与启停

在[后台 → 广告归因](https://leafread.ai/admin/appsflyer)分别配置 iOS 和 Android。两端默认关闭。首次接入需安装含 SDK 的原生版本，之后调整开关、密钥和已接入的事件无需重新发版。

1. 填写对应应用的 **Dev Key**，启用后客户端会获取它来初始化 SDK。服务端默认使用 **API2 + Dev Key** 回传。可选填仅供服务端使用的 **S2S Key**，保存后该平台改用 **API3 + S2S Key**。清除 S2S Key 并保存可切回 API2。回传失败时不会换接口重发。两种密钥均加密保存，后台不回显。
2. 勾选要回传的事件。`first_interaction` 记录首次完成故事续写，`UserActivated` 记录达到激活门槛，默认 2 轮。12 个业务事件均由服务端发送。若只保留 SDK 的安装和启动统计，保持平台开关开启，取消勾选全部事件并保存。
3. 选择 iOS 授权时机，打开对应平台开关并保存。应用在启动和首页挂载时检查配置。保存会使该平台旧配置下待投递的事件失效。关闭开关会保留密钥，清空调试安装白名单可关闭调试。

## iOS 授权与隐私

默认在首次 Home 可见并完成渲染约 1.5 秒后请求系统跟踪授权（ATT），也可选首次完成故事续写后请求。AppsFlyer SDK 7 在 `init` 前由应用发起原生 ATT 请求，不使用旧版 SDK 的 ATT 等待超时。实际弹窗取决于系统设置、应用前台状态和用户此前的选择。

仅在 ATT 为 `authorized` 时启动 iOS SDK 并允许用户级 S2S 回传。拒绝、受限或尚未选择时只使用 Apple 的 SKAdNetwork 汇总归因，不影响阅读和 AI。用户可在系统“设置 → 隐私与安全性 → 跟踪”中撤回授权。归因不发送私人书籍、正文、笔记、AI 对话或邮箱。

## OneLink

已预留活动参数到公开故事的映射。计划于 2027-01-01 接入真实域名并重新打包，当前不提供可用的 OneLink 跳转。

## App Review Notes

按提审期间 iOS 开关的实际状态选用。开启版适用于默认的首页触发时机。

### 已开启

> On an eligible iPhone, open the app and keep Home visible. If you have not already made a tracking choice, the app requests App Tracking Transparency permission about 1.5 seconds after Home appears. iOS may suppress the prompt based on system settings or a previous choice. We start AppsFlyer and send user-level attribution events only if you allow tracking. You can decline and still use reading and AI features.

### 已关闭

> AppsFlyer attribution is disabled for iOS in the current configuration. The app does not request tracking permission or start AppsFlyer while this setting is off. Reading and AI features remain available without tracking permission.
