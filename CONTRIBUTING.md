# Contributing

## Before You Send Changes

1. Keep OpenClaw installation code out of scope. Changes should live inside this plugin repository.
2. Preserve the current contract: this plugin adds Crawl4AI as `crawl4ai__*` tools and does not replace `web_fetch`.
3. Prefer explicit proxy-aware behavior over ambient shell inheritance for outbound traffic.

## Local Development

```bash
npm install
npm test
```

If you are changing runtime behavior, also verify a packaged install:

```bash
npm pack
openclaw plugins install --dangerously-force-unsafe-install --force ./openclaw-crawl4ai-plugin-<version>.tgz
openclaw crawl4ai up
openclaw crawl4ai doctor
```

Before publishing or asking for release review, run:

```bash
npm run release:verify
```

Use `npm run release:verify:keep-evidence` only when you are intentionally preserving a failed temporary state for debugging.

## Pull Request Notes

- Describe whether the change affects packaging, runtime wiring, proxy handling, or diagnostics.
- Include the verification commands you ran.
- Call out any behavior that is WSL/Linux-specific.
