# @ihyeon/qa-mcp

[![Glama MCP Server](https://glama.ai/mcp/servers/hyeonse-swing/qa-mcp/badges/score.svg)](https://glama.ai/mcp/servers/hyeonse-swing/qa-mcp)

`@ihyeon` QA 생태계(`browser-error-log`, `error-to-test`, `flow-qa`, `demo-video`, `perf-median`, `webview-bridge-mock`, `a11y-gate`)를 AI 코딩 에이전트에서 안전하게 호출할 수 있도록 제공하는 로컬 전용 [Model Context Protocol (MCP)](https://modelcontextprotocol.io) 서버입니다.

> English documentation: [README.md](https://github.com/hyeonse-swing/qa-mcp/blob/main/README.md)
> [Glama MCP 디렉터리](https://glama.ai/mcp/servers/hyeonse-swing/qa-mcp)에서 도구 정의와 품질 점수를 확인하거나 [MCP Inspector](https://glama.ai/mcp/inspector)로 미리 점검할 수 있습니다.

![@ihyeon/qa-mcp 아키텍처 및 9종 MCP 도구 개요](https://raw.githubusercontent.com/hyeonse-swing/qa-mcp/main/docs/assets/qa-mcp-overview.png)

## 핵심 특징

- **최소 런타임 의존성:** 기본 설치 의존성은 `@modelcontextprotocol/sdk`와 `zod` 두 개뿐입니다. 7종의 `@ihyeon/*` 패키지는 선택적 `peerDependencies`로 필요할 때만 워크스페이스에서 로드합니다.
- **내장 무의존성 QA 도구(0 선택 의존성):** `qa_validate_contract`는 11종의 `@ihyeon` JSON 스키마와 5종의 교차 계약 쌍(`suite+report`, `errors+reference`, `errors+profile`, `perf-report+budget`, `a11y-report+baseline`)을 검증하고, `qa_check_bridge_timeline`은 WebView 브리지 타임라인을 별도 패키지 설치 없이 점검합니다.
- **워크스페이스 샌드박스 기본 적용:** 모든 입출력 경로를 `--workspace` 기준으로 어휘 검증 및 `realpath` 검증하여 상위 경로 탈출(`../`), 외부 절대 경로, 널 바이트, 심볼릭 링크 우회를 차단합니다.
- **사람 검토 게이트 보존:** `qa_analyze_errors`는 `@ihyeon/error-to-test`의 사람 검토 단계를 우회하지 않습니다.
- **ESM + CommonJS 듀얼 지원:** Node 22/24/26, npm, strict 격리 `pnpm` 환경에서 모두 동작합니다.

## 빠른 시작

워크스페이스와 설치된 선택 패키지 상태를 먼저 점검합니다:

```bash
npx -y @ihyeon/qa-mcp doctor --workspace /path/to/your/project
```

사용 중인 MCP 클라이언트 설정 스니펫을 출력합니다:

```bash
# Claude Desktop (claude_desktop_config.json) / Claude Code (.mcp.json)
npx -y @ihyeon/qa-mcp init-config --client claude-desktop --workspace /path/to/your/project
npx -y @ihyeon/qa-mcp init-config --client claude-code --workspace /path/to/your/project

# Cursor (.cursor/mcp.json) / VS Code (.vscode/mcp.json)
npx -y @ihyeon/qa-mcp init-config --client cursor --workspace /path/to/your/project
npx -y @ihyeon/qa-mcp init-config --client vscode --workspace /path/to/your/project

# Codex CLI (~/.codex/config.toml)
npx -y @ihyeon/qa-mcp init-config --client codex --workspace /path/to/your/project

# Antigravity / 일반 JSON MCP 클라이언트
npx -y @ihyeon/qa-mcp init-config --client antigravity --workspace /path/to/your/project
```

사용하려는 QA 도구만 프로젝트에 선택 설치하세요:

```bash
npm install -D @ihyeon/error-to-test @ihyeon/flow-qa @ihyeon/demo-video @ihyeon/perf-median @ihyeon/webview-bridge-mock @ihyeon/a11y-gate
```

## 제공 MCP 도구 및 리소스

| 이름 | 종류 | 필요한 선택 패키지 | 설명 |
|---|---|---|---|
| `qa_validate_contract` | Tool | 없음 (내장) | 11종 `@ihyeon` JSON 계약 또는 5종 교차 계약 쌍(`suite+report`, `errors+reference`, `errors+profile`, `perf-report+budget`, `a11y-report+baseline`) 검증 |
| `qa_check_bridge_timeline` | Tool | 없음 (내장) | `webview-bridge-mock/timeline-1` 내보내기 검증 및 어댑터·채널별 집계, 오류·지연·누락 채널·eviction 점검 |
| `qa_analyze_errors` | Tool | `@ihyeon/error-to-test` | 브라우저 오류 그룹화 및 회귀 테스트 초안 생성(사람 검토 필수 유지) |
| `qa_trace_error` | Tool | `@ihyeon/error-to-test` | 검증된 분석 번들에서 `{ project, eventId }` 추적 |
| `qa_run_flow` | Tool | `@ihyeon/flow-qa` | 검토된 Flow QA 스위트 실행(`dryRun` 및 실패 케이스 연결 재실행 `rerunFromRunDir` 지원) |
| `qa_compare_runs` | Tool | `@ihyeon/flow-qa` | 두 저장 실행 결과 비교 및 스텝 단위 차이 근거 반환 |
| `qa_record_replay` | Tool | `@ihyeon/demo-video` | 저장된 Flow QA 실행을 MP4 또는 FFmpeg 없는 WebM 영상으로 녹화 |
| `qa_measure_perf` | Tool | `@ihyeon/perf-median` | Lighthouse 반복 측정 중앙값 수집(`url`/`serveDir`) 또는 두 성능 리포트 비교(예산 검증 및 `.md`/`.html`/`.json` 출력) |
| `qa_check_a11y` | Tool | `@ihyeon/a11y-gate` | WCAG 2.0/2.1 A/AA 접근성 스캔(`url`/`serveDir`, Light/Dark·Desktop/Mobile) 또는 `a11y-gate/report-1` vs `baseline-1` 비교(만료 면제 검증 및 `.json`/`.md`/`.html` 출력) |
| `qa://workspace/runs` | Resource | 없음 (내장) | `<workspace>/.flowqa/runs`의 저장된 실행 목록(읽기 전용 JSON) |

같은 경로, 테마, 뷰포트 이름과 크기에서 해당 규칙을 검사해야만 기준선의 위반을 해결로 판정합니다. 이전 보고서나 기준선에 근거가 없으면 미검사로 남습니다. 전체 검사를 다시 실행해 화면 크기가 포함된 기준선을 만드세요.

`qa_check_a11y`에도 같은 판정 기준을 적용하려면 워크스페이스에 `@ihyeon/a11y-gate` 0.1.2 이상을 설치하세요.

`qa_validate_contract`는 다른 임계값이 올바르더라도 알 수 없는 예산 키가 있으면 검증에 실패합니다. 예를 들어 `maxLCPMs`는 `maxLcpMs`로 고쳐야 합니다. `qa_measure_perf`에도 같은 키 검사를 적용하려면 워크스페이스에 `@ihyeon/perf-median` 0.1.4 이상을 설치하세요. 예산에 지정한 측정값이 없으면 검증에 실패합니다. FCP와 LCP는 0보다 커야 합니다.

## 보안

워크스페이스 샌드박스, 자식 프로세스 환경변수 시크릿 필터링, 취약점 제보 절차는 [SECURITY.md](https://github.com/hyeonse-swing/qa-mcp/blob/main/SECURITY.md)를 참고하세요.

## 라이선스

MIT © Hyeonse Im

## 개인정보와 보관

원문을 요청에 넣는 inlineText보다 inputPath를 권장합니다. stdio 응답에서는 본문·자유 형식 이슈 문구·예시 이벤트 ID·선택자·오류 원문을 줄입니다. 클라이언트가 나머지 메타데이터를 보관할 수 있습니다. 로컬 원본 묶음은 별도로 비공개 관리하세요. 합성 데이터를 사용하세요. 원격 재생은 서버 운영자가 QA_MCP_ALLOW_REMOTE_REPLAY=1을 설정하고 호출에서 allowRemote를 지정해야 합니다. Demo Video 0.5.2 이상에서 maskSelectors로 가릴 영역을 추가할 수 있습니다.
