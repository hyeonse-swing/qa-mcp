# Security Policy

## Supported Versions

Security fixes are released on the latest `0.x` release line of `@ihyeon/qa-mcp`.

## Threat Model & Built-in Safeguards

`@ihyeon/qa-mcp` runs locally over `stdio` on behalf of an MCP client (Claude Code, Codex CLI, Antigravity, Cursor, etc.). To minimize blast radius:

- **Workspace Sandboxing (`src/core/sandbox.ts`):** Every file input and output path is resolved lexically and via `fs.realpath` against the configured `--workspace` directory. Path traversal (`../`), absolute paths outside the workspace, null bytes, and symlink escapes are rejected with `SandboxError`.
- **Child Environment Filtering (`safeChildEnv`):** Secret/token variables (`*_TOKEN`, `*_SECRET`, `*_API_KEY`, `*_PASSWORD`, `AWS_*`, `GITHUB_TOKEN`, `NPM_TOKEN`, etc.) are stripped before invoking child processes such as `@ihyeon/demo-video`.
- **Human Review Gate Preservation:** `qa_analyze_errors` never passes `reviewed: true` to `@ihyeon/error-to-test`; draft test candidates always require explicit human review before execution.
- **No Network Listeners:** The server communicates strictly over `stdio` and opens no inbound network ports.

## Reporting a Vulnerability

Please do not open a public issue for security vulnerabilities. Report privately via [GitHub Security Advisories](https://github.com/hyeonse-swing/qa-mcp/security/advisories/new) with reproduction steps and affected versions.
