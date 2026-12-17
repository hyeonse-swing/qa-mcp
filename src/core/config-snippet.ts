import path from 'node:path';

export type McpClientTarget = 'claude' | 'codex' | 'antigravity' | 'generic';

export function buildClientConfigSnippet(
  client: McpClientTarget,
  workspaceDir: string,
): { client: McpClientTarget; format: 'json' | 'toml'; snippet: string } {
  const absWorkspace = path.resolve(workspaceDir);
  if (client === 'codex') {
    const snippet = [
      '[mcp_servers.ihyeon_qa]',
      'command = "npx"',
      `args = ["-y", "@ihyeon/qa-mcp", "--workspace", ${JSON.stringify(absWorkspace)}]`,
    ].join('\n') + '\n';
    return { client, format: 'toml', snippet };
  }

  const entry = {
    command: 'npx',
    args: ['-y', '@ihyeon/qa-mcp', '--workspace', absWorkspace],
  };
  const payload = {
    mcpServers: {
      'ihyeon-qa': entry,
    },
  };
  return {
    client,
    format: 'json',
    snippet: `${JSON.stringify(payload, null, 2)}\n`,
  };
}
