import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import path from 'node:path';
import {
  buildClientConfigSnippet,
  createQaMcpServer,
  createWorkspaceSandbox,
  inspectOptionalTools,
  isSupportedMcpClient,
  PACKAGE_VERSION,
  SUPPORTED_MCP_CLIENTS,
} from './index.js';

const HELP_TEXT = `@ihyeon/qa-mcp v${PACKAGE_VERSION}

Local-first MCP server for the @ihyeon QA ecosystem (workspace-sandboxed).

Usage:
  qa-mcp [--workspace <dir>]                         Start stdio MCP server (default)
  qa-mcp doctor [--workspace <dir>] [--json]         Inspect Node, workspace, and optional @ihyeon packages
  qa-mcp init-config [--client <name>] [--workspace <dir>]
                                                     Print MCP client config (claude-desktop|claude-code|cursor|codex|vscode|antigravity|claude|generic)
  qa-mcp --version | -v                              Print package version
  qa-mcp --help | -h                                 Print this help text

Tools exposed over MCP:
  qa_validate_contract     Validate 11 @ihyeon JSON schemas or 5 cross-contract pairs (0 optional deps)
  qa_check_bridge_timeline Check WebView bridge timeline channels, latency, errors & evictions (0 optional deps)
  qa_analyze_errors        Group errors & draft candidates via @ihyeon/error-to-test
  qa_trace_error           Trace { project, eventId } in a verified analysis directory
  qa_run_flow              Validate & run a reviewed Flow QA suite (supports dryRun & linked rerun)
  qa_compare_runs          Compare two saved Flow QA runs with step-level diff evidence
  qa_record_replay         Record a saved Flow QA run to MP4 or FFmpeg-free WebM via @ihyeon/demo-video
  qa_measure_perf          Measure Lighthouse medians or compare perf reports/budgets via @ihyeon/perf-median
  qa_check_a11y            Scan WCAG 2.0/2.1 A/AA accessibility or compare against a baseline via @ihyeon/a11y-gate

Resource exposed:
  qa://workspace/runs    Read-only JSON list of saved runs in <workspace>/.flowqa/runs
`;

function parseFlag(
  argv: readonly string[],
  flag: string,
): { present: boolean; value?: string; missingValue?: boolean } {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === flag) {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        return { present: true, missingValue: true };
      }
      return { present: true, value: next };
    }
    if (argv[i].startsWith(`${flag}=`)) {
      const val = argv[i].slice(flag.length + 1);
      if (!val) return { present: true, missingValue: true };
      return { present: true, value: val };
    }
  }
  return { present: false };
}

export async function main(
  argv: readonly string[],
  io: { stdout: (s: string) => void; stderr: (s: string) => void } = {
    stdout: s => process.stdout.write(s),
    stderr: s => process.stderr.write(s),
  },
): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    io.stdout(HELP_TEXT);
    return 0;
  }
  if (argv.includes('--version') || argv.includes('-v')) {
    io.stdout(`${PACKAGE_VERSION}\n`);
    return 0;
  }

  const command = argv[0] && !argv[0].startsWith('-') ? argv[0] : 'serve';
  const workspaceFlag = parseFlag(argv, '--workspace');
  if (workspaceFlag.missingValue) {
    io.stderr('Missing value for --workspace.\n');
    return 2;
  }
  const workspaceArg = workspaceFlag.value ?? process.cwd();

  if (command === 'init-config') {
    const clientFlag = parseFlag(argv, '--client');
    if (clientFlag.missingValue) {
      io.stderr('Missing value for --client.\n');
      return 2;
    }
    const rawClient = clientFlag.value ?? 'generic';
    if (!isSupportedMcpClient(rawClient)) {
      io.stderr(
        `Unknown --client "${rawClient}". Expected one of: ${SUPPORTED_MCP_CLIENTS.join(', ')}.\n`,
      );
      return 2;
    }
    const result = buildClientConfigSnippet(rawClient, workspaceArg);
    io.stdout(result.snippet);
    return 0;
  }

  if (command === 'doctor') {
    const jsonMode = argv.includes('--json');
    let workspaceRoot = path.resolve(workspaceArg);
    let workspaceValid = true;
    let workspaceError: string | undefined;
    try {
      const sb = await createWorkspaceSandbox(workspaceArg);
      workspaceRoot = sb.root;
    } catch (error) {
      workspaceValid = false;
      workspaceError = error instanceof Error ? error.message : String(error);
    }

    const tools = inspectOptionalTools(workspaceRoot);
    const report = {
      package: '@ihyeon/qa-mcp',
      version: PACKAGE_VERSION,
      node: process.version,
      workspace: workspaceRoot,
      workspaceValid,
      ...(workspaceError ? { workspaceError } : {}),
      builtInTools: ['qa_validate_contract', 'qa_check_bridge_timeline'],
      optionalPackages: tools,
    };

    if (jsonMode) {
      io.stdout(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      io.stdout(`@ihyeon/qa-mcp v${PACKAGE_VERSION} (Node ${process.version})\n`);
      io.stdout(`Workspace: ${workspaceRoot} (${workspaceValid ? 'OK' : `ERROR: ${workspaceError}`})\n`);
      io.stdout(`Built-in (0 optional peers): qa_validate_contract, qa_check_bridge_timeline\n`);
      io.stdout(`Optional @ihyeon peer packages:\n`);
      for (const tool of tools) {
        const state = tool.installed
          ? `OK${tool.version ? ` (${tool.version})` : ''}`
          : `MISSING -> ${tool.installCommand}`;
        io.stdout(`  - ${tool.packageName}: ${state}\n`);
      }
    }
    return workspaceValid ? 0 : 1;
  }

  if (command !== 'serve') {
    io.stderr(`Unknown command "${command}". Run "qa-mcp --help" for usage.\n`);
    return 2;
  }

  try {
    const { server } = await createQaMcpServer({ workspace: workspaceArg });
    const transport = new StdioServerTransport(process.stdin, process.stdout, {
      maxBufferSize: 16 * 1024 * 1024,
    });
    await server.connect(transport);
    return 0;
  } catch (error) {
    io.stderr(`Failed to start @ihyeon/qa-mcp: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
