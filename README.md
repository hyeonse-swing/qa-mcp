# @ihyeon/qa-mcp

[![Glama MCP Server](https://glama.ai/mcp/servers/hyeonse-swing/qa-mcp/badges/score.svg)](https://glama.ai/mcp/servers/hyeonse-swing/qa-mcp)

Local-first [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server exposing the `@ihyeon` QA ecosystem (`browser-error-log`, `error-to-test`, `flow-qa`, `demo-video`, `perf-median`, `webview-bridge-mock`, `a11y-gate`) to AI coding agents with strict workspace sandboxing and optional peer adapters.

> 한국어 문서는 [README.ko.md](https://github.com/hyeonse-swing/qa-mcp/blob/main/README.ko.md)를 참고하세요.
> Inspect tools and quality scores on [Glama MCP Directory](https://glama.ai/mcp/servers/hyeonse-swing/qa-mcp) or test online with [Glama MCP Inspector](https://glama.ai/mcp/inspector).

![@ihyeon/qa-mcp architecture and 9-tool overview](https://raw.githubusercontent.com/hyeonse-swing/qa-mcp/main/docs/assets/qa-mcp-overview.png)

## Why `@ihyeon/qa-mcp`?

- **Minimal runtime footprint:** Only `@modelcontextprotocol/sdk` and `zod` are installed by default. All seven `@ihyeon/*` QA packages are optional `peerDependencies` resolved lazily from your workspace.
- **Zero-dependency built-in QA tools:** `qa_validate_contract` validates 11 `@ihyeon` JSON schemas and 5 cross-contract pairs (`suite+report`, `errors+reference`, `errors+profile`, `perf-report+budget`, `a11y-report+baseline`), and `qa_check_bridge_timeline` inspects WebView bridge timelines with zero optional peers installed.
- **Workspace-sandboxed by default:** All input/output paths are verified lexically and via `realpath` against `--workspace` (blocks `../` traversal, external absolute paths, null bytes, and symlink escapes).
- **Review gate preserved:** `qa_analyze_errors` never bypasses `@ihyeon/error-to-test`'s human review gate.
- **Dual ESM + CommonJS + TypeScript declarations:** Works in ESM, CommonJS, Node 22/24/26, npm, and strict isolated `pnpm`.

## Quick Start

Inspect your workspace and installed `@ihyeon/*` peers:

```bash
npx -y @ihyeon/qa-mcp doctor --workspace /path/to/your/project
```

Generate an MCP client configuration snippet:

```bash
# Claude Desktop (claude_desktop_config.json) / Claude Code (.mcp.json)
npx -y @ihyeon/qa-mcp init-config --client claude-desktop --workspace /path/to/your/project
npx -y @ihyeon/qa-mcp init-config --client claude-code --workspace /path/to/your/project

# Cursor (.cursor/mcp.json) / VS Code (.vscode/mcp.json)
npx -y @ihyeon/qa-mcp init-config --client cursor --workspace /path/to/your/project
npx -y @ihyeon/qa-mcp init-config --client vscode --workspace /path/to/your/project

# Codex CLI (~/.codex/config.toml)
npx -y @ihyeon/qa-mcp init-config --client codex --workspace /path/to/your/project

# Antigravity / generic JSON MCP clients
npx -y @ihyeon/qa-mcp init-config --client antigravity --workspace /path/to/your/project
```

Install only the optional `@ihyeon/*` peer packages you want to call from your workspace:

```bash
npm install -D @ihyeon/error-to-test @ihyeon/flow-qa @ihyeon/demo-video @ihyeon/perf-median @ihyeon/webview-bridge-mock @ihyeon/a11y-gate
```

## MCP Tools & Resource

| Name | Type | Optional Peer Required | Purpose |
|---|---|---|---|
| `qa_validate_contract` | Tool | None (built-in) | Validate 11 `@ihyeon` JSON contracts or 5 cross-contract pairs (`suite+report`, `errors+reference`, `errors+profile`, `perf-report+budget`, `a11y-report+baseline`) |
| `qa_check_bridge_timeline` | Tool | None (built-in) | Validate and inspect `webview-bridge-mock/timeline-1` exports (per-adapter/channel counts, bridge errors, latency, missing channels, evictions) |
| `qa_analyze_errors` | Tool | `@ihyeon/error-to-test` | Group browser errors and draft traceable regression test candidates (preserves human review gate) |
| `qa_trace_error` | Tool | `@ihyeon/error-to-test` | Trace `{ project, eventId }` inside a verified analysis bundle |
| `qa_run_flow` | Tool | `@ihyeon/flow-qa` | Validate and execute a reviewed Flow QA suite (`dryRun` and linked failed-case `rerunFromRunDir` supported) |
| `qa_compare_runs` | Tool | `@ihyeon/flow-qa` | Compare two saved Flow QA runs with case transitions and per-step diff evidence |
| `qa_record_replay` | Tool | `@ihyeon/demo-video` | Record a saved Flow QA run to MP4 or FFmpeg-free WebM (`dryRun`, `lang: "en" \| "ko"`) |
| `qa_measure_perf` | Tool | `@ihyeon/perf-median` | Measure multi-run Lighthouse medians (`url` / `serveDir`) or compare two `perf-median/report-1` files with optional budget and `.md`/`.html`/`.json` output |
| `qa_check_a11y` | Tool | `@ihyeon/a11y-gate` | Scan WCAG 2.0/2.1 A/AA accessibility (`url` / `serveDir`, Light/Dark, Desktop/Mobile) or compare `a11y-gate/report-1` against `a11y-gate/baseline-1` with waiver expiry checks and `.json`/`.md`/`.html` output |
| `qa://workspace/runs` | Resource | None (built-in) | Read-only JSON inventory of saved runs in `<workspace>/.flowqa/runs` |

A baseline finding can be resolved only if its exact rule ran on the same route, theme, viewport name and dimensions. Missing coverage in older reports or baselines counts as unscanned. Regenerate the baseline with a complete scan to record dimensions.

For the same coverage checks in `qa_check_a11y`, use `@ihyeon/a11y-gate` 0.1.2 or later in your workspace.

`qa_validate_contract` rejects unknown budget keys even when other thresholds are valid. For example, change `maxLCPMs` to `maxLcpMs`. Use `@ihyeon/perf-median` 0.1.4 or later in your workspace for the same key checks in `qa_measure_perf`. A configured threshold fails if its measurement is missing. FCP and LCP must be positive.

## Programmatic API

```ts
import { createQaMcpServer, validateContractJson } from '@ihyeon/qa-mcp';

const check = validateContractJson(JSON.stringify({ project: 'shop', eventId: 'evt-1' }));
const { server, sandbox } = await createQaMcpServer({ workspace: process.cwd() });
```

CommonJS is also supported via `require('@ihyeon/qa-mcp')`.

## Requirements & Compatibility

- **Node.js:** `^22.13.0 || ^24.0.0 || >=26.0.0`
- **OS:** Linux, macOS, Windows
- **Module Formats:** Native ESM (`import`) and CommonJS (`require`) with full `.d.ts` types

## Security

See [SECURITY.md](https://github.com/hyeonse-swing/qa-mcp/blob/main/SECURITY.md) for the workspace sandbox model, environment filtering, and private vulnerability reporting.

## License

MIT © Hyeonse Im

## Privacy and retention

Prefer inputPath over inlineText. The local stdio server removes payloads, free-form issue text, example event IDs, selectors and error bodies from tool responses. Clients can retain the remaining metadata. Stored source bundles are separate and should stay private. Use synthetic data. Remote video replay requires the operator to set QA_MCP_ALLOW_REMOTE_REPLAY=1 and the tool call to specify allowRemote. With Demo Video 0.5.2 or later, use maskSelectors for additional private areas.
