<div align="center">

# Chat Demo Android

**简体中文**　·　[English](README.en.md)

基于 [DeepSeek 官方开源 Chat Demo](https://github.com/deepseek-ai/chat-demo) 二次开发的第三方 Android 客户端。

[![Android 7.0+](https://img.shields.io/badge/Android-7.0%2B-237A53)](#安装与使用)
[![Release](https://img.shields.io/github/v/release/czx6688/chat-demo-android?label=release&color=2563eb)](https://github.com/czx6688/chat-demo-android/releases/latest)
[![Source checks](https://github.com/czx6688/chat-demo-android/actions/workflows/ci.yml/badge.svg)](https://github.com/czx6688/chat-demo-android/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/license-MIT-475569)](LICENSE)

**[下载 Android 安装包 · 1.3.0](https://github.com/czx6688/chat-demo-android/releases/download/v1.3.0/Chat-Demo-1.3.0.apk)**　·　[全部版本](https://github.com/czx6688/chat-demo-android/releases)　·　[构建指南](#本地开发)

</div>

![五种皮肤从左到右依次为经典蓝、尊贵黑金、樱粉、琥珀、青翠](docs/images/skin-preview.png)

## 安装与使用

1. 准备 Android 7.0 或以上设备，Android System WebView 需为 119 或以上版本。
2. 从[发布页](https://github.com/czx6688/chat-demo-android/releases/latest)下载 APK，核对附件旁的 SHA-256 后安装。已安装本仓库 1.2.0 的用户可直接升级，建议先导出备份。
3. 打开 **设置 → 数据管理 → API Key**，填写自己的 DeepSeek API Key。调用费用由你的账户承担，详见 [DeepSeek 定价](https://api-docs.deepseek.com/quick_start/pricing/)。

> [!IMPORTANT]
> **导入前请留意历史图片自动上传。** 配置 API Key 后，应用在前台联网时会从新到旧逐个处理近 7 天更新过的会话，包括刚导入的记录。即使没有打开会话或发消息，当前分支中有本地原件且需要补传的图片也会上传到 DeepSeek 文件接口。更早的会话在打开时处理。
>
> 这一步使用流量和远端存储，不发送聊天正文或文档，也不调用聊天模型。切到后台会暂停。当前没有关闭开关，请在导入前确认图片可以上传。

## 功能与 Android 改进

| 功能 | 使用方式 |
| --- | --- |
| 对话与搜索 | 使用 `deepseek-flash`，可开启深度思考、联网搜索、语音输入和朗读。 |
| 选择与复制 | 1.3.0 支持跨段选取回复文字，限制选区不越过当前正文或思考块。整条复制保留 Markdown，也可单独复制代码。 |
| 历史迁移 | 用 ZIP 迁移多轮聊天与图片。批量写入数据，校验后切换图片存储，减少重复读写。 |
| 图文长对话 | 优先处理正在查看的会话，发送时复用已完成和进行中的图片上传。 |
| 阅读与外观 | 支持 Markdown、代码高亮、KaTeX 公式、Mermaid 图表、五种皮肤和深浅色模式。 |

<details>
<summary>查看图片编辑器与操作说明</summary>

拍照后自动打开编辑器。从相册或文件选择器添加的图片，点草稿缩略图即可逐张编辑。支持固定比例裁剪、长图定位、旋转、翻转、亮度、对比度、饱和度、马赛克、涂鸦和移动文字。静态 JPEG、PNG、WebP 在本机编辑。

<img src="docs/images/photo-editor-1.1.0.png" width="280" alt="图片编辑器">

</details>

## 大文件导入实测

在同一台电脑上，用 Chrome 模拟 Android 运行环境，对比 [官方 v0.1.4](https://github.com/deepseek-ai/chat-demo/releases/tag/v0.1.4) 和本项目 1.2.0。每份合成备份含 1,024 个会话、24,576 条消息和 1,024 张图片。下表为每组 3 次离线测试的中位数。

| ZIP | 官方导入 | 本项目导入 | 官方生成 ZIP | 本项目生成 ZIP |
| --- | ---: | ---: | ---: | ---: |
| 562 MB · Store | 14.30 s | **7.29 s** | 6.59 s | **0.76 s** |
| 544 MB · Deflate | 22.49 s | **4.11 s** | 5.47 s | **0.72 s** |

每次导入后均重新打开数据库，核对会话数、消息数和图片可读性。导出计时仅含 ZIP 生成，未计入保存到磁盘的时间。1.3.0 沿用相同的导入导出代码。实际手机耗时会因设备和备份内容而异。

## 数据与权限

- 聊天记录保存在本机。发送消息时，相关消息、附件引用、设备日期、时间和时区会发给 DeepSeek。城市级位置需要授权。语音输入需要麦克风权限，语音输入和朗读会调用 DeepSeek API。
- 添加图片或受支持的文档时，附件可能在发送前上传。导入 ZIP 会显示进度，校验通过后会替换本机现有会话与附件。请先导出备份。

## 技术栈

React、TypeScript、Rspack、Zustand、IndexedDB、Capacitor、Java、Gradle、pnpm。静态检查使用 Oxlint。

## 本地开发

需要 Git、Node.js 22.23.2 或兼容版本、pnpm 11.25.0。

```sh
git clone https://github.com/czx6688/chat-demo-android.git
cd chat-demo-android
pnpm install --frozen-lockfile
pnpm dev
```

打开终端显示的本地地址，默认端口 8090。在应用中打开 **设置 → 数据管理 → API Key**，填写从 DeepSeek 开放平台获取的 Key。Android 版使用 Android Keystore 保护本地 Key。浏览器预览仅将 Key 保留在内存中，刷新后需要重新填写。

```sh
pnpm type
pnpm lint
pnpm test
pnpm build
```

`pnpm test` 使用合成数据和模拟 API，不会调用真实服务。

## 构建 Android APK

准备 JDK 21、Android SDK Platform 36 和 Android SDK Build-Tools 36.0.0。配置 `JAVA_HOME` 和 `ANDROID_HOME`，或在本机的 `android/local.properties` 中设置 `sdk.dir`。

```sh
pnpm android:sync
cd android
./gradlew assembleDebug
```

Windows PowerShell 中使用 `.\gradlew.bat assembleDebug`。输出位于 `android/app/build/outputs/apk/debug/app-debug.apk`。这是由本机调试证书签名的 Debug APK。

首次构建请先执行 `pnpm android:sync`。此步骤生成与本机依赖路径对应的 Capacitor Gradle 配置。

## 常见问题

**API Key 被拒绝，或无法更换模型？** 在数据管理中重新保存有效的 DeepSeek API Key，确认账户具有 API 权限和可用余额。当前版本使用固定的 `deepseek-flash` 模型。

**如何计费？** 对话、联网工具、内容审查和语音等调用按 DeepSeek 开放平台的实际用量计费。费率和可用配额以你的账户及官方说明为准。 [DeepSeek 定价](https://api-docs.deepseek.com/quick_start/pricing/)

**联网搜索如何使用？** 在输入区开启搜索。如果 API 不可用，检查设备网络和账户权限。开启搜索后，由模型决定是否调用工具。

**历史和附件由谁保存？** 会话记录保存在本地。Android 版会按上方隐私提示提前上传历史图片，新添加的附件也可能在发送前上传。发送消息时，相关消息、设备时间、可选城市和附件引用会发给 DeepSeek。导出的 `chat-demo-history-*.zip` 可能包含私人会话和图片原件，请妥善保存。公开版使用独立的 Android 应用 ID。若需迁移，使用旧应用导出，再在 Chat Demo 导入。

**为什么无法覆盖安装？** 同一应用 ID 的更新需要兼容的签名。自行构建的 APK 可能使用不同证书。卸载前请先导出备份并确认可用。

## 许可证

项目保留上游 MIT 许可证及版权声明。第三方依赖和资源适用各自许可证，见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。

感谢 [DeepSeek Chat Demo](https://github.com/deepseek-ai/chat-demo) 的开源贡献。本项目由第三方维护，与 DeepSeek 无官方隶属关系。另见 [第三方许可](THIRD_PARTY_NOTICES.txt) 和 [安全问题反馈](SECURITY.md)。
