import path from 'node:path';

export const SUPPORTED_MCP_CLIENTS = [
  'claude-desktop',
  'claude-code',
  'cursor',
  'codex',
  'vscode',
  'antigravity',
  'claude',
  'generic',
] as const;

export type McpClientTarget = (typeof SUPPORTED_MCP_CLIENTS)[number];

export function isSupportedMcpClient(value: string): value is McpClientTarget {
  return (SUPPORTED_MCP_CLIENTS as readonly string[]).includes(value);
}

export interface ClientConfigSnippetResult {
  client: McpClientTarget;
  format: 'json' | 'toml';
  snippet: string;
  configPath?: string;
}

export function buildClientConfigSnippet(
  client: McpClientTarget,
  workspaceDir: string,
): ClientConfigSnippetResult {
  const absWorkspace = path.resolve(workspaceDir);
  const args = ['-y', '@ihyeon/qa-mcp', '--workspace', absWorkspace];

  if (client === 'codex') {
    const snippet = [
      '[mcp_servers.ihyeon_qa]',
      'command = "npx"',
      `args = ["-y", "@ihyeon/qa-mcp", "--workspace", ${JSON.stringify(absWorkspace)}]`,
    ].join('\n') + '\n';
    return {
      client,
      format: 'toml',
      snippet,
      configPath: '~/.codex/config.toml',
    };
  }

  if (client === 'vscode') {
    const payload = {
      servers: {
        'ihyeon-qa': {
          type: 'stdio',
          command: 'npx',
          args,
        },
      },
    };
    return {
      client,
      format: 'json',
      snippet: `${JSON.stringify(payload, null, 2)}\n`,
      configPath: '.vscode/mcp.json',
    };
  }

  if (client === 'claude-code') {
    const payload = {
      mcpServers: {
        'ihyeon-qa': {
          type: 'stdio',
          command: 'npx',
          args,
        },
      },
    };
    return {
      client,
      format: 'json',
      snippet: `${JSON.stringify(payload, null, 2)}\n`,
      configPath: '.mcp.json',
    };
  }

  const configPathMap: Partial<Record<McpClientTarget, string>> = {
    'claude-desktop': 'claude_desktop_config.json',
    cursor: '.cursor/mcp.json',
    antigravity: '~/.gemini/antigravity/mcp_config.json',
  };

  const payload = {
    mcpServers: {
      'ihyeon-qa': {
        command: 'npx',
        args,
      },
    },
  };
  return {
    client,
    format: 'json',
    snippet: `${JSON.stringify(payload, null, 2)}\n`,
    ...(configPathMap[client] ? { configPath: configPathMap[client] } : {}),
  };
}
