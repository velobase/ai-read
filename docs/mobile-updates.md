# LeafRead 移动端热更新

叶子使用 [EAS Update](https://docs.expo.dev/eas-update/deployment/) 分发 JavaScript 和应用资源。移动端和 Web 共用 [Expo 项目标识](../expo-project.json)。Web 后台入口是 `/admin/updates`，Expo 控制台入口是 [bypage-reader](https://expo.dev/accounts/attune-dating-team/projects/bypage-reader/updates)。

## 构建和生效时机

| EAS 构建配置 | 渠道       | 更新方式                   |
| ------------ | ---------- | -------------------------- |
| development  | 无         | 本地调试关闭 OTA           |
| preview      | preview    | 内部分发，使用生产环境配置 |
| production   | production | 正式分发，使用生产环境配置 |

SDK 58 使用 React Native 0.88 和原生的 SceneDelegate。仍在使用 SDK 57 的设备需要先安装新版原生包，才能接收与 SDK 58 指纹匹配的更新。

两个渠道分别指向同名分支。第一次接入需要重新构建并安装带 `expo-updates` 的原生包。原有安装无法通过热更新添加这个模块。管理员在 EAS 上创建新版本后，匹配平台和 [runtime 指纹](https://docs.expo.dev/eas-update/runtime-versions/) 的安装会在启动时检查并后台下载，通常下次冷启动使用新版本。应用不在阅读中主动重载。

原生库、权限、SDK 或配置插件更改可能改变指纹。此时先构建新安装包。以下示例在 `apps/mobile` 执行，仅在安排原生发布时运行。构建会占用 EAS 额度。

```sh
npx --yes eas-cli@28.5.0 build --profile preview --platform ios
npx --yes eas-cli@28.5.0 build --profile production --platform ios
```

## 管理员权限

部署环境沿用登录和数据库中的 `User.isAdmin`。通过服务端 Secret 配置权限。令牌只交给 Web 服务端，不写到公开前缀变量、移动端项目、浏览器或 Git。

| 变量                     | 用途                                                                                                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `EXPO_TOKEN`             | 使用有该项目访问权的 [Expo 限权令牌或机器人令牌](https://docs.expo.dev/accounts/programmatic-access/)。受保护渠道仍由 EAS 校验发布权限。未配置时后台显示接入提示。 |
| `EXPO_UPDATE_PUBLISHERS` | 允许变更发布状态的叶子管理员用户 ID，多个 ID 用英文逗号分隔。未配置时只有查看权限。在管理页可以看到自己的 ID。                                                     |
| `EXPO_UPDATE_CHANNELS`   | 后台允许写入的渠道，默认 `preview`。设为空值时只读。仅在允许正式发布的环境配置 `preview,production`。这项限制不影响外部 CLI 或 Expo 控制台。                       |

本地访客模式从仓库根目录运行 `npm run dev`，`APP_ORIGIN` 必须与访问地址完全一致且使用 `http://127.0.0.1:端口`。仅在 `AUTH_ENABLED=false`、没有 Google 登录配置且显式指定 `EXPO_UPDATE_CHANNELS=preview` 时，可在仓库根目录未跟踪的 `.env.local` 设置独立的随机密码 `LEAF_PREVIEW_ADMIN_PASSWORD`（至少 32 个字符）。用 `local-preview` 和该密码登录热更新页，把 `local-preview` 加入发布名单后即可写预览。此身份无书城权限。部署环境继续使用正式管理员登录。

部署 Web 时无需打包移动端工程或 EAS CLI。后台用服务端令牌访问 Expo 的 GraphQL 接口。该接口依据 EAS CLI 28.5 的实现，字段可能变化，所有请求都集中在 [expo-api.ts](../apps/web/src/lib/server/expo-api.ts)。协议不匹配时中止操作，使用请求编号查看完整服务端错误。

## 发一个版本

1. 在已登录 EAS 的开发机或 CI 上，选定要发布的提交，从仓库根目录运行下方命令。脚本使用 production 环境构建资源，只发到 preview 渠道。命令会上传并分发更新。
2. 在预览包检查更新效果、书架数据和阅读进度，核对 EAS 中的提交、平台与指纹。没有相应指纹的安装包时，新版本不会送达。
3. 在管理页选择平台，点击预览卡片的「重新发布预览」。核对目标平台、原生指纹、当前版本及选中的更新组。填写说明后确认。后台复用同一份制品，发布后 EAS 返回一个新组 ID。每次只发布所选平台。
4. 刷新页面核对预览发布记录。只有明确开放正式渠道写权限后，使用 production 环境构建的预览制品才可「发布到正式渠道」。在 preview 环境打包的本地调试制品不参与正式发布。

```sh
npm --prefix apps/mobile run update:preview -- --platform ios --message "修复阅读进度显示"
```

Android 内测包的构建命令见[移动端说明](../apps/mobile/README.md)。发布前在环境中设置与安装包相同的公开项目令牌 `BYPAGE_ANDROID_POSTHOG_KEY`。下面的命令只更新 Android 预览渠道。运行时指纹需与 APK 内的 `assets/fingerprint` 一致。预览包的 PostHog 会话回放受远端采样和遮挡配置控制，正式版关闭采集。

```sh
npm --prefix apps/mobile run update:preview:android -- --message "修复阅读进度显示"
```

## 暂停和回退

- 「暂停分发」影响所选渠道的全部平台和原生版本。已下载的内容仍可能生效。暂停期间不能发布到该渠道，恢复分发后设备可以继续获取匹配更新。
- 要恢复某个版本，点击对应的原生指纹筛选，再选择目标渠道该平台的旧记录「回退到此版本」。要使用安装包自带的 JS，选择「回到内置版本」。两种操作均遵循 [Expo 回退机制](https://docs.expo.dev/eas-update/rollbacks/)，不会自动回退本地数据库、服务器或原生代码。
- 后台只写入标准的同名映射。正式分支被多个渠道共用、涉及灰度、代码签名或自定义分发地址的更新请使用相应的 EAS 工具。后台不会取消保护或强行结束灰度。
- Web 写入串行处理，提交前会再次核对正式渠道当前版本。独立操作 Expo 控制台或 CLI 不受 Web 的锁约束，避免同时发布。如果上游未确认结果，先查 EAS 和服务端日志，避免重复提交。
