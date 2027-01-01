<div align="center">

<img src="docs/images/readme-header.svg" width="660" alt="">

# 📱 Chat Demo Android

[简体中文](README.md)　·　**English**

A third-party Android client built on [DeepSeek’s open-source Chat Demo](https://github.com/deepseek-ai/chat-demo).

[![Android 7.0+](https://img.shields.io/badge/Android-7.0%2B-237A53)](#faq)&ensp;[![Release](https://img.shields.io/github/v/release/czx6688/chat-demo-android?label=release&color=2563eb)](https://github.com/czx6688/chat-demo-android/releases/latest)
&emsp;&ensp;
[![Source checks](https://github.com/czx6688/chat-demo-android/actions/workflows/ci.yml/badge.svg)](https://github.com/czx6688/chat-demo-android/actions/workflows/ci.yml)&ensp;[![MIT](https://img.shields.io/badge/license-MIT-475569)](LICENSE)

**[<sub><img src="docs/images/download.svg" width="20" alt=""></sub> Download APK · 1.4.0](https://github.com/czx6688/chat-demo-android/releases/download/v1.4.0/Chat-Demo-1.4.0.apk)**<br>
· [All releases](https://github.com/czx6688/chat-demo-android/releases)&emsp;&emsp;· [Build guide](#development)

</div>

Chat Demo is an Android AI chat client based on [DeepSeek’s official open-source Chat Demo](https://github.com/deepseek-ai/chat-demo). A third party develops this project independently.<br>
Enter your own **DeepSeek API key** in the app. API usage is billed to your DeepSeek account.

> This is an independent, community-developed project. It is not an official DeepSeek product and is not affiliated with, endorsed by, or sponsored by DeepSeek.

> [!IMPORTANT]
> **Privacy notice for 1.2.0**<br>
> To reduce the wait when sending a message in an existing chat after importing your history, the Android app **uploads historical images in advance**. Once you enter an API key, the app processes conversations updated in the **last seven days** one at a time, starting with the most recently updated. This happens while the app is online and in the foreground, even if you haven’t opened those conversations or sent a new message. Older conversations are processed when you open them.
>
> Only images from the current branch that still need uploading and have originals on the device are sent to the DeepSeek Files API. This uses network data and remote storage. Uploading images in advance **sends no chat text or documents and makes no calls to the chat model**, so it incurs no API charges. Uploads pause when the app goes into the background and can resume when it returns to the foreground.

## ✨ Features

- Chat with DeepSeek’s `deepseek-flash` model. You can enable **deep thinking and web search**.
- Messages include the device’s **local date, time to the minute and time zone** to help the AI avoid errors about the current time. On Android, you can also grant permission to share your city.
- Manage multiple conversations on your device and **import or export ZIP backups**. The app shows import progress and replaces the conversations and attachments on your device after validation.
- Select **images or supported documents** to attach. The app uploads attachments to DeepSeek so the model can read supported content.
- The [editor](docs/images/photo-editor-1.1.0.png) opens automatically after you take a photo. For images from your gallery or files, tap each draft thumbnail to edit it.<br>
  Tools include fixed-ratio cropping, navigation within long images, fine rotation, flipping, brightness, contrast, saturation, mosaic, drawing and movable text. The app edits still JPEG, PNG and WebP images locally.
- Display **Markdown, syntax-highlighted code, KaTeX formulas and Mermaid diagrams**.
- Use **voice input and read-aloud** through the DeepSeek API. Voice input requires microphone permission.
- Choose from [nine skins](#theme-preview) and turn **Liquid Glass** on or off independently.

## 📊 How does Chat Demo Android compare with DeepSeek’s free web app?

| Feature | DeepSeek’s free web app | Chat Demo Android |
| --- | --- | --- |
| **Usage and billing** | Free with usage limits. You can’t resume long conversations after 7 or more days of inactivity. | Billed based on actual API usage, with a 1M-token context window |
| **Content moderation** | The web app applies strict moderation rules and automatically withdraws replies that violate them | Uses the API’s default safety level (LOW) |
| **Appearance** | DeepSeek’s standard interface | Five classic skins and four illustrated skins, all with light and dark modes and optional Liquid Glass |
| **Image editing** | DeepSeek’s built-in attachment tools | Built-in tools for cropping, rotation, pixelation, drawing and text editing |
| **Time awareness** | Requires a web search to check the current time | Automatically provides the device’s exact local date, time and time zone |

<a name="theme-preview"></a>

## 🎨 Theme preview

Choose a skin in **Settings → General**. **Liquid Glass** is off by default and works with any skin.

**Illustrated skins**　Orbit · Tide · Sunset · Ink Wash

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/illustrated-dark.jpg">
  <img src="docs/images/illustrated-light.jpg" alt="New chats in Orbit, Tide, Sunset and Ink Wash, followed by General settings with Liquid Glass enabled">
</picture>

<details>
<summary><strong>Classic skins</strong>　Classic Blue · Royal Black Gold · Rose · Amber · Jade</summary>

![Five classic skins](docs/images/skin-preview.png)

</details>

## 🧩 Technology stack

`React`, `TypeScript`, `Rspack`, `Zustand`, `IndexedDB`, `Capacitor`, `Java`, `Gradle` and `pnpm`.<br>
`Oxlint` handles static analysis.

<a name="development"></a>

## 💻 Development

You’ll need `Git`, `Node.js 22.23.2` or a compatible version, and `pnpm 11.25.0`.

```sh
git clone https://github.com/czx6688/chat-demo-android.git
cd chat-demo-android
pnpm install --frozen-lockfile
pnpm dev
```

Open the local address shown in the terminal. The default port is `8090`. Go to <kbd>Settings</kbd> → <kbd>Data</kbd> → <kbd>API Key</kbd> and enter the key you obtained from the DeepSeek platform. Android uses Android Keystore to protect your local key. The browser preview keeps the key in memory only, so you’ll need to enter it again after refreshing the page.

```sh
pnpm type
pnpm lint
pnpm test
pnpm build
```

`pnpm test` uses synthetic data and a mock API. It makes no calls to the live service.

## 📦 Build an Android APK

Install `JDK 21`, `Android SDK Platform 36` and `Android SDK Build-Tools 36.0.0`. Set `JAVA_HOME` and `ANDROID_HOME`. You can also specify the SDK location with `sdk.dir` in your local `android/local.properties` file.

```sh
pnpm android:sync
cd android
./gradlew assembleDebug
```

In Windows PowerShell, use `.\gradlew.bat assembleDebug`. The output is a debug APK signed with your local debug certificate at `android/app/build/outputs/apk/debug/app-debug.apk`.

**Before your first build**, run `pnpm android:sync` to generate the Capacitor Gradle configuration for your local dependency paths.

<a name="faq"></a>

## ❓ FAQ

<details>
<summary><strong>Why was my API key rejected, or why can’t I switch models?</strong></summary>

Save a valid DeepSeek API key again under Data. Check that your account has API access and sufficient funds. This version uses the fixed `deepseek-flash` model.

</details>

<details>
<summary><strong>How is usage billed?</strong></summary>

DeepSeek bills for chat, web tools, content moderation, voice services and other calls based on actual usage. Check your account and the official documentation for rates and quotas. [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing/)

</details>

<details>
<summary><strong>How do I use web search?</strong></summary>

Turn on search in the message composer. If the API is unavailable, check your network connection and account permissions. Once search is enabled, the model decides when to use the tool.

</details>

<details>
<summary><strong>Where are my chat history and attachments stored?</strong></summary>

Conversations are stored locally. The Android app uploads historical images in advance as described in the privacy notice above. Newly added attachments may also upload before you send a message. When you send a message, the app shares relevant messages, device time, your city if enabled, and attachment references with DeepSeek. Keep exported `chat-demo-history-*.zip` files safe because they may contain private conversations and original images. The public version has its own Android application ID. To migrate, export your history from the old app and import it into Chat Demo.

</details>

<details>
<summary><strong>How do I install the APK?</strong></summary>

You need Android 7.0 or later and Android System WebView 119 or later. After downloading the APK, verify its SHA-256 against the value on the release page before allowing Android to install apps from that source. Updates with the same application ID must use a compatible signing certificate. Debug APKs are for testing only.

</details>

## 📜 License

This project retains the upstream MIT license and copyright notice. Third-party dependencies and resources are subject to their respective licenses. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
