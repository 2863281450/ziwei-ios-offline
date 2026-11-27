# 紫微排盘 · iPhone 应用与免签网页版

## Safari / 主屏幕网页版

部署入口：[紫微排盘网页版](https://2863281450.github.io/ziwei-ios-offline/)。首次部署需手动运行 **Deploy iPhone Web PWA** 工作流。

- 用 iPhone 的 Safari 打开，在分享菜单选择「添加到主屏幕」；无需 Apple 开发者账号、签名、数据线或电脑。
- 首次联网打开并完成静态资源缓存后，可以离线排盘和读取本浏览器存盘；**AI 始终需要联网**，不是离线模型。
- 网页版 Key **仅在当前网页会话内存中使用**，不写入 localStorage、IndexedDB、Service Worker 缓存或 GitHub；刷新或结束会话后需重新填写。只有 API 地址、模型和 token 上限可作为公共配置保存在本浏览器。这不是原生 Keychain。
- API 仅支持 HTTPS，浏览器直连你选择的兼容服务。服务商必须允许本站 Origin 的 CORS 请求；跨域失败不会使用公共代理或自动重试，请联系服务商或换支持浏览器的服务。
- 命盘保存在此浏览器本地，没有本程序的云同步。清除 Safari 网站数据、隐私模式结束或系统回收可能导致丢失；原生应用、Safari 和主屏幕网页 App 的存储不保证互通。建议先添加主屏幕后在其中存盘。
- 页面更新不会强制刷新正在编辑的表单或解读，亦不清存盘。托管平台会收到正常的静态网页访问请求；本程序不把命盘/Key 打进公开网页或仓库。

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck:pwa
npm run test:pwa
npm run build:pwa
```

网页版已通过 [Pages 发布工作流](https://github.com/2863281450/ziwei-ios-offline/actions/runs/45956671639)、702 项全假数据 AI 桥回归及 14 组 SW/入口检查。已在真实 HTTPS 地址上用隔离浏览器验证 430px/320px 布局、假服务商流式输出、明确发送同意、4096 预算、姓名删减、Key 不入存储、键盘高度、返回网页清 Key 但保留输入草稿，以及真实 Service Worker 断网刷新后恢复十二宫与原始时分。未读取用户真实资料、未调用真实付费模型，也未声称已在用户 iPhone 上安装；真实 Safari/服务商仍需使用者验证。

以下是保留的原生 iOS 版说明。两种入口不能混淆：PWA 不需要签名，原生 IPA 仍需要。

## 原生 iOS 工程

UIKit + WKWebView 本机容器、内置 React 排盘页面与引擎、原生 URLSession AI 网络、Keychain 密钥存储。不是依赖网页服务器的快捷方式，也不需要 Android、Ubuntu 或 DSH 常驻。

## 先分清：构建不等于安装

- 此仓库提供**未签名的 iPhoneOS IPA 构建**，不是模拟器安装包。
- **未签名 IPA 无法直接安装到普通 iPhone。** 还需与你的设备和账户匹配的签名与描述文件；不要把源代码 ZIP 当作 IPA。
- 免费个人开发签名有期限和设备/功能限制；TestFlight / App Store 通常需要 Apple Developer Program。会员费用与签名服务不包含在免费云构建中，审核也不保证通过。
- 本项目不需要你把 Apple ID 密码、证书、私钥、模型 API Key 或命盘上传到 GitHub。

## 没有 Mac：GitHub 免费云构建

1. 将这份**安全源码**上传到自己的公开仓库，保持根目录结构不变。
2. 在仓库的 Actions 里启用工作流，选择 **Build unsigned iPhone app → Run workflow**。
3. 等待 Node/Swift 核心测试、iPhoneOS 构建和 iPhone 模拟器两阶段检查通过。
4. 在该次运行的 Artifacts 下载 **Ziwei-unsigned-iphoneos**；解压后有未签名 IPA、构建报告与模拟器截图。
5. 签名安装另行处理。保持相同 Bundle ID 与签名团队，避免更新时变成另一个应用。

工作流只允许手动触发，不定时运行、不在 push/PR 自动构建；使用标准 `macos-15`，没有付费 larger runner，也不申请 Apple 凭据。构建产物保留 7 天。公开仓库标准 runner 的免费政策和存储限额以 [GitHub 官方说明](https://docs.github.com/en/billing/concepts/product-billing/github-actions)为准；[Apple 会员说明](https://developer.apple.com/programs/whats-included/)另计。

## 日常使用

- 排盘、宫位详情、本命/大限/流年、命盘库均可离线使用。
- 首次安装 iOS 版时，AI Key 需在应用里填写；安卓和浏览器的存盘不会自动同步到 iPhone。
- AI 需要联网并可能产生模型服务商费用；默认上限 4096 tokens，必须明确同意和点击发送，不自动生成、重试或续写。
- 命盘里的姓名、原始出生日期时间与地点在发送前删减；你主动写在问题里的文字会原样发送，不要输入不希望上传的资料。
- 只有公开的原版主题/宫位/四化提问模板；作者未公开的商业系统提示词不能复刻。
- 传统命理解读仅供文化学习和娱乐，不是事实预测、医疗或投资依据。

## 安全设计

- API Key 使用非同步、仅本设备的 iOS Keychain 项目，绑定服务来源和安装身份；不回显、不放入网页存储或 IPA。
- 首次安装会处理卸载后残留的本应用旧 Keychain 项目；正常更新保留配置。存储损坏/锁定不会被误判为新安装并自动重置。
- 页面只加载自带 `ziwei-local://app/` 资源，CSP 禁止直接联网、远程脚本和子 frame；原生桥验证主 frame、本机来源、动作和大小。
- 自定义 scheme 不依赖 WebKit 的 localStorage 实现：同步文档化 prompt 桥只允许命盘/外观两个键，写入受保护、排除备份的本机原子文件；读写失败不降级为假存盘。
- 网络采用系统 TLS 校验、禁重定向/自动重试，限制并发与时间，错误不回显服务商原始响应。非 loopback 必须 HTTPS；本地 HTTP 的 ATS 表现仍应在目标系统验证。
- 没有广告、统计、远程配置或跟踪 SDK；不读取 DSH 配置、真实存盘或原安卓签名。
- 卸载/清除应用会丢失本机存盘；没有云同步。不要通过清除数据来排查存储错误。

## Mac 上自行构建

需要 Xcode 16 或更新版本、Node 22、XcodeGen，最低 iOS 16。

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm run audit
npm run typecheck
npm run test:bootstrap
npm run build:web
swift test --package-path ios/Core
brew install xcodegen
xcodegen generate --spec ios/project.yml --project ios
open ios/Ziwei.xcodeproj
```

在 Xcode 选择自己的签名团队和 iPhone。云端不填写 Development Team，不嵌入证书或描述文件。

## 验证边界

已实际通过 [macOS 云端验收](https://github.com/2863281450/ziwei-ios-offline/actions/runs/45946110319)：公开源码审查、TypeScript、15 组 bootstrap/外观测试、Swift Core 测试、Release iPhoneOS arm64 编译，以及 iPhone 17 Pro / iOS 26.2 模拟器的真实 WK 启动、存盘回读和重启恢复十二宫。已人工查看模拟器截图，确认全屏显示、非旧机型黑边兼容模式。

交付物仍是未签名 IPA，未在真实 iPhone 安装，也没有调用真实付费模型。真实设备的签名、锁屏 Keychain、触感及模型服务连通性仍需由使用者验证。

模拟器检查仅在 DEBUG 且显式传入 `--ci-smoke-home` / `--ci-smoke-chart` 时启用，用明确标注的虚构 CI_SAMPLE：检查真实 WK DOM、本机无密钥配置、原子存盘回读，以及重启恢复十二宫。Release 完全排除这段探针和样本，不调用真实付费模型。

界面采用 iOS 风格，不代表所有控件都以 SwiftUI 重写；系统键盘、触感、字号与签名安装行为由实际 iPhone 决定。

## 来源与许可

基于 [Renhuai123/ziwei-doushu](https://github.com/Renhuai123/ziwei-doushu)，MIT 许可；白名单客户端源码快照可独立构建，不需要原安卓目录。原版模板和排盘算法保持，不打包原站私有后端。

React、ReactDOM、Framer Motion、iztro、lunar-javascript 的许可随工程及 App 内资源提供；图标为原创，未打包 Apple 字体或 SF Symbols。设计参考 [Apple 材质](https://developer.apple.com/design/human-interface-guidelines/materials)和[动效指南](https://developer.apple.com/design/human-interface-guidelines/motion)。
