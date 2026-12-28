<div align="center">

# Chat Demo Android

[简体中文](README.md)　·　**English**

A third-party Android client built on [DeepSeek’s open-source Chat Demo](https://github.com/deepseek-ai/chat-demo).

[![Android 7.0+](https://img.shields.io/badge/Android-7.0%2B-237A53)](#installation)
[![Release](https://img.shields.io/github/v/release/czx6688/chat-demo-android?label=release&color=2563eb)](https://github.com/czx6688/chat-demo-android/releases/latest)
[![Source checks](https://github.com/czx6688/chat-demo-android/actions/workflows/ci.yml/badge.svg)](https://github.com/czx6688/chat-demo-android/actions/workflows/ci.yml)
[![MIT](https://img.shields.io/badge/license-MIT-475569)](LICENSE)

**[Download APK · 1.3.0](https://github.com/czx6688/chat-demo-android/releases/download/v1.3.0/Chat-Demo-1.3.0.apk)**　·　[All releases](https://github.com/czx6688/chat-demo-android/releases)　·　[Build guide](#development)

</div>

![Five themes in blue, black and gold, pink, amber, and green](docs/images/skin-preview.png)

## Installation

1. Use Android 7.0 or later with Android System WebView 119 or newer.
2. Download the APK from [Releases](https://github.com/czx6688/chat-demo-android/releases/latest) and verify its SHA-256 against the digest next to the asset. If you installed 1.2.0 from this repository, you can upgrade in place. Back up your chats first.
3. Open **Settings → Data → API Key** and enter your own DeepSeek API key. Usage is billed to your account. See [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing/).

> [!IMPORTANT]
> **Review automatic image uploads before importing a backup.** With an API key configured, the app processes chats updated in the last seven days, newest first, while online and in the foreground. This includes imported chats. Even without opening a chat or sending a message, the app can upload locally available images from its active branch to the DeepSeek Files API if they need uploading. Older chats are processed when opened.
>
> This uses network data and remote storage. Preparation sends no chat text or documents and makes no model request. It pauses in the background. There is no opt-out switch, so check your images before importing.

## Features and Android enhancements

| Feature | What you can do |
| --- | --- |
| Chat and search | Use `deepseek-flash` with optional deep thinking, web search, voice input and read-aloud. |
| Selection and copy | In 1.3.0, select across paragraphs within one reply or thinking block. Copy a whole reply as Markdown or a code block separately. |
| History transfer | Move conversations and images in ZIP archives. Batched writes and a storage switch after validation reduce duplicate image writes. |
| Long chats | The active conversation gets priority. Sending reuses completed and ongoing image uploads. |
| Reading | Render Markdown, highlighted code, KaTeX and Mermaid. Choose from five themes and light or dark mode. |

<details>
<summary>View the photo editor and controls</summary>

The editor opens after taking a photo. Tap a draft thumbnail to edit an image from your gallery or file picker. Crop to a preset ratio, navigate long images, rotate, flip, adjust brightness, contrast and saturation, apply mosaic, draw or move text. Editing static JPEG, PNG and WebP images happens on the device.

<img src="docs/images/photo-editor-1.1.0.png" width="280" alt="Photo editor">

</details>

## Large archive benchmarks

We compared [upstream v0.1.4](https://github.com/deepseek-ai/chat-demo/releases/tag/v0.1.4) with this project’s 1.2.0 on the same desktop in Chrome simulating Android. Each synthetic backup contained 1,024 chats, 24,576 messages and 1,024 images. Values are medians of three offline runs.

| ZIP | Upstream import | Android fork import | Upstream export | Android fork export |
| --- | ---: | ---: | ---: | ---: |
| 562 MB · Store | 14.30 s | **7.29 s** | 6.59 s | **0.76 s** |
| 544 MB · Deflate | 22.49 s | **4.11 s** | 5.47 s | **0.72 s** |

Each run reopened the database and checked chat and message counts and image availability. Export times cover ZIP creation only, excluding disk writes. Version 1.3.0 retains the same archive code. Phone performance varies by hardware and archive contents.

## Data and permissions

- Chats are stored locally. Sending a message shares relevant messages, attachment references, device date, time and time zone with DeepSeek. City-level location is optional. Voice input needs microphone access. Both speech features use the DeepSeek API.
- Images and supported documents may upload when attached, before you send a message. Import shows progress and replaces existing conversations and attachments after validation. Export a backup first.

## Technology

React, TypeScript, Rspack, Zustand, IndexedDB, Capacitor, Java, Gradle, pnpm and Oxlint.

## Development

Use Git, Node.js 22.23.2 or a compatible version, and pnpm 11.25.0.

```sh
git clone https://github.com/czx6688/chat-demo-android.git
cd chat-demo-android
pnpm install --frozen-lockfile
pnpm dev
```

Open the local URL printed by the terminal. The default port is 8090. Android protects your API key with Android Keystore. The browser preview keeps it in memory only, so you need to enter it again after reloading.

```sh
pnpm type
pnpm lint
pnpm test
pnpm build
```

`pnpm test` uses synthetic data and a mock API.

## Build an Android APK

Install JDK 21, Android SDK Platform 36 and Android SDK Build-Tools 36.0.0. Set `JAVA_HOME` and `ANDROID_HOME`. Alternatively, set the SDK path via `sdk.dir` in `android/local.properties`.

```sh
pnpm android:sync
cd android
./gradlew assembleDebug
```

Run `pnpm android:sync` before the first build to generate Capacitor’s Gradle configuration for your local dependencies. In Windows PowerShell, use `.\gradlew.bat assembleDebug`. The debug APK is signed with your local debug certificate and written to `android/app/build/outputs/apk/debug/app-debug.apk`.

## FAQ

**Why was my key rejected? Can I change models?** Save your key again under Settings → Data. Check API access and account balance. This version uses the fixed `deepseek-flash` model.

**How is usage billed?** Check your DeepSeek account and [pricing](https://api-docs.deepseek.com/quick_start/pricing/) for rates and limits on chat, tools, moderation and voice features.

**How does web search work?** Enable search in the composer. The model decides when to use it. If search fails, check connectivity and account permissions.

**How do I move my history?** Export from the old app and import the ZIP in Chat Demo. This client uses a separate Android application ID. Keep `chat-demo-history-*.zip` files private because they may contain conversations and original images. Review the automatic upload notice above before importing.

**Why won’t the APK install over my current version?** Android requires compatible signing certificates for updates. Locally built APKs may have a different signature. Export and verify your backup before uninstalling.

## License and credits

Thanks to [DeepSeek Chat Demo](https://github.com/deepseek-ai/chat-demo) for the upstream project. This third-party client has no official affiliation with DeepSeek. It retains the upstream MIT license and copyright notices. See [LICENSE](LICENSE), [NOTICE](NOTICE), [third-party licenses](THIRD_PARTY_NOTICES.txt) and [security reporting](SECURITY.md).
