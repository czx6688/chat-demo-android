<div align="center">

<img src="docs/images/readme-header.svg" width="660" alt="">

# 📱 Chat Demo Android

**简体中文**　·　[English](README.en.md)

基于 [DeepSeek 官方开源 Chat Demo](https://github.com/deepseek-ai/chat-demo) 二次开发的第三方 Android 客户端。

[![Android 7.0+](https://img.shields.io/badge/Android-7.0%2B-237A53)](#常见问题)&ensp;[![Release](https://img.shields.io/github/v/release/czx6688/chat-demo-android?label=release&color=2563eb)](https://github.com/czx6688/chat-demo-android/releases/latest)
&emsp;&ensp;
[![Source checks](https://github.com/czx6688/chat-demo-android/actions/workflows/ci.yml/badge.svg)](https://github.com/czx6688/chat-demo-android/actions/workflows/ci.yml)&ensp;[![MIT](https://img.shields.io/badge/license-MIT-475569)](LICENSE)

**[<sub><img src="docs/images/download.svg" width="20" alt=""></sub> 下载 Android 安装包 · 1.4.0](https://github.com/czx6688/chat-demo-android/releases/download/v1.4.0/Chat-Demo-1.4.0.apk)**<br>
· [全部版本](https://github.com/czx6688/chat-demo-android/releases)&emsp;&emsp;· [构建指南](#本地开发)

</div>

Chat Demo 是一个基于 [DeepSeek 官方开源 Chat Demo](https://github.com/deepseek-ai/chat-demo) 二次开发的 Android AI 聊天客户端。项目由第三方独立开发。<br>
你需要在应用内填写自己的 **DeepSeek API Key**，API 调用产生的费用由你的 DeepSeek 账户承担。

> [!IMPORTANT]
> **1.2.0 隐私提示**<br>
> 为了极大减少导入聊天后旧窗口发送信息的等待时间，Android 版会**提前上传历史聊天的图片**。填写 API Key 后，应用在前台联网时，会按最近更新时间从新到旧逐个处理**近 7 天的会话**，即使你没有打开会话或发送新消息。更早的会话在打开时处理。
>
> 这一步只将当前分支中尚需上传、且有原件的聊天历史图片发送到 DeepSeek 文件接口，会消耗流量和远端存储空间。提前上传**不会发送聊天正文、上传文档或调用聊天模型**，因此不会造成api计费。切到后台时暂停，回到前台后可继续。

## ✨ 功能概述

- 使用 DeepSeek `deepseek-flash` 模型进行普通对话，可开启**深度思考和联网搜索**。
- 发送消息时加入**设备本地日期、精确到分钟的时间和时区**，避免AI回答出现时间幻觉。Android 上可授权加入城市级位置。
- 在设备本地管理多个会话，**导入或导出 ZIP 备份**。导入时显示进度，校验通过后替换当前设备上的会话和附件。
- 可主动选择**图片或受支持的文档**。附件会上传至 DeepSeek，由模型读取受支持的内容。
- 拍照后自动打开[编辑器](docs/images/photo-editor-1.1.0.png)。从相册或文件选择的图片可通过草稿缩略图逐张编辑。<br>
  支持固定比例裁剪、长图定位、旋转微调、翻转、亮度、对比度、饱和度、马赛克、涂鸦和可移动文字。静态 JPEG、PNG 和 WebP 均在设备本地编辑。
- 支持 **Markdown、语法高亮、KaTeX 公式和 Mermaid 图表**。
- 支持**语音输入和朗读**，相关请求使用 DeepSeek API。语音输入需要麦克风权限。
- 可在[九款皮肤](#皮肤预览)中自由切换，也可单独开启**液态玻璃**。

## 📊 与 DeepSeek 免费网页版有什么区别？

<div align="center">

| 对比项目 | DeepSeek 免费网页版 | Chat Demo Android |
| :---: | :--- | :--- |
| **使用额度** | 免费使用，受平台额度限制，<br>不支持7天以上未聊的长对话 | 按 API 实际用量计费，<br>上下文文本限制为1M |
| **内容安全审核** | 采用官方网页版严格审核机制，<br>自动撤回违反策略的回答 | 采用 API 默认安全检测等级（LOW） |
| **个性化外观** | 官方提供的界面 | 五款经典皮肤、四款插画皮肤，<br>支持深浅色模式和液态玻璃 |
| **图片处理** | 使用官方提供的附件功能 | 内置图片裁剪、旋转、马赛克、<br>涂鸦及文字编辑 |
| **时间感知** | 需主动联网搜索感知时间 | 主动提供设备本地精确日期、<br>时间及所在时区 |

</div>

<a name="皮肤预览"></a>

## 🎨 皮肤预览

在 **设置 → 通用设置** 中选择皮肤。**液态玻璃**默认关闭，可搭配任意皮肤使用。

**插画皮肤**　星轨 · 潮汐 · 落日 · 水墨

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/illustrated-dark.jpg">
  <img src="docs/images/illustrated-light.jpg" alt="星轨、潮汐、落日、水墨的新对话页面，以及开启液态玻璃的通用设置">
</picture>

<details>
<summary><strong>经典皮肤</strong>　经典蓝 · 尊贵黑金 · 樱粉 · 琥珀 · 青翠</summary>

![五款经典皮肤预览](docs/images/skin-preview.png)

</details>

## 🧩 技术栈

`React`、`TypeScript`、`Rspack`、`Zustand`、`IndexedDB`、`Capacitor`、`Java`、`Gradle`、`pnpm`。<br>
静态检查使用 `Oxlint`。

<a name="本地开发"></a>

## 💻 本地开发

需要 `Git`、`Node.js 22.23.2` 或兼容版本、`pnpm 11.25.0`。

```sh
git clone https://github.com/czx6688/chat-demo-android.git
cd chat-demo-android
pnpm install --frozen-lockfile
pnpm dev
```

打开终端显示的本地地址，默认端口 `8090`。在应用中打开 <kbd>设置</kbd> → <kbd>数据管理</kbd> → <kbd>API Key</kbd>，填写从 DeepSeek 开放平台获取的 Key。Android 版使用 Android Keystore 保护本地 Key。浏览器预览仅将 Key 保留在内存中，刷新后需要重新填写。

```sh
pnpm type
pnpm lint
pnpm test
pnpm build
```

`pnpm test` 使用合成数据和模拟 API，不会调用真实服务。

## 📦 构建 Android APK

准备 `JDK 21`、`Android SDK Platform 36` 和 `Android SDK Build-Tools 36.0.0`。配置 `JAVA_HOME` 和 `ANDROID_HOME`，或在本机的 `android/local.properties` 中设置 `sdk.dir`。

```sh
pnpm android:sync
cd android
./gradlew assembleDebug
```

Windows PowerShell 中使用 `.\gradlew.bat assembleDebug`。输出位于 `android/app/build/outputs/apk/debug/app-debug.apk`。这是由本机调试证书签名的 Debug APK。

**首次构建**请先执行 `pnpm android:sync`。此步骤生成与本机依赖路径对应的 Capacitor Gradle 配置。

<a name="常见问题"></a>

## ❓ 常见问题

<details>
<summary><strong>API Key 被拒绝，或无法更换模型？</strong></summary>

在数据管理中重新保存有效的 DeepSeek API Key，确认账户具有 API 权限和可用余额。当前版本使用固定的 `deepseek-flash` 模型。

</details>

<details>
<summary><strong>如何计费？</strong></summary>

对话、联网工具、内容审查和语音等调用按 DeepSeek 开放平台的实际用量计费。费率和可用配额以你的账户及官方说明为准。 [DeepSeek 定价](https://api-docs.deepseek.com/quick_start/pricing/)

</details>

<details>
<summary><strong>联网搜索如何使用？</strong></summary>

在输入区开启搜索。如果 API 不可用，检查设备网络和账户权限。开启搜索后，由模型决定是否调用工具。

</details>

<details>
<summary><strong>历史和附件由谁保存？</strong></summary>

会话记录保存在本地。Android 版会按上方隐私提示提前上传历史图片，新添加的附件也可能在发送前上传。发送消息时，相关消息、设备时间、可选城市和附件引用会发给 DeepSeek。导出的 `chat-demo-history-*.zip` 可能包含私人会话和图片原件，请妥善保存。公开版使用独立的 Android 应用 ID。若需迁移，使用旧应用导出，再在 Chat Demo 导入。

</details>

<details>
<summary><strong>如何安装 APK？</strong></summary>

需要 Android 7.0 或更高版本，以及 Android System WebView 119 或更高版本。下载 APK 后核对 Release 页面提供的 SHA-256，再允许 Android 安装该来源的应用。同一应用 ID 的更新必须使用兼容签名。Debug APK 仅供测试。

</details>

## 📜 许可证

项目保留上游 MIT 许可证及版权声明。第三方依赖和资源适用各自许可证，见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。
