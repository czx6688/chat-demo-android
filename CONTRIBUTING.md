# Contributing to Chat Demo Android

Discuss larger changes in an issue before opening a pull request. Keep changes focused and include steps that reproduce the behavior using synthetic data.

- Install dependencies with `pnpm install --frozen-lockfile`.
- Run `pnpm type`, `pnpm lint`, `pnpm test`, and `pnpm build`. For Android changes, also run `pnpm android:sync` and the Gradle build.
- Keep upstream and third-party copyright and license notices. Include the source and license for new assets or dependencies.
- Keep real API keys, tokens, passwords, signing material, account identifiers, device paths, private chat exports, screenshots, and request logs out of commits, issues, pull requests, and CI output.
- Use the private reporting process in [SECURITY.md](SECURITY.md) for security issues.
