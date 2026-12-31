# Connect the Venly Finance MCP to your AI client

`@venlyfinance/settlement-mcp` is a local MCP server. It talks stdio and starts in **mock mode** unless `VENLY_ENV` says otherwise: no credentials, no network, and every write stays in a local sandbox. Needs Node 20 or newer.

| Client | Setup |
|---|---|
| Claude Code | `claude mcp add --transport stdio venly-finance -e VENLY_ENV=mock -- npx -y @venlyfinance/settlement-mcp` |
| Codex CLI | `codex mcp add venly-finance --env VENLY_ENV=mock -- npx -y @venlyfinance/settlement-mcp`, or add the TOML block below to `~/.codex/config.toml` |
| Grok Build | `grok mcp add --transport stdio -e VENLY_ENV=mock venly-finance -- npx -y @venlyfinance/settlement-mcp` (writes `~/.grok/config.toml`, or `./.grok/config.toml` with `--scope project`). The command configures the Grok terminal. The Agents Window uses mcp.json, so merge the same mcpServers entry used for Cursor.
| Claude Desktop | Merge the `venly-finance` entry from [claude-desktop.json](claude-desktop.json) into the existing `mcpServers` object in `claude_desktop_config.json`. If the file does not exist yet, use [claude-desktop.json](claude-desktop.json) as the whole file. Then restart Claude Desktop. Config file: macOS `~/Library/Application Support/Claude/claude_desktop_config.json`, Windows `%APPDATA%\Claude\claude_desktop_config.json`, Linux `~/.config/Claude/claude_desktop_config.json` |
| Cursor | Copy [cursor.mcp.json](cursor.mcp.json) to `.cursor/mcp.json` in your project, or merge its `venly-finance` entry into `mcpServers` in `~/.cursor/mcp.json` |
| Gemini CLI | Merge the `venly-finance` entry from [gemini.settings.json](gemini.settings.json) into `mcpServers` in `~/.gemini/settings.json`, then run `/mcp` to check the server |
| VS Code (GitHub Copilot agent mode) | Copy [vscode.mcp.json](vscode.mcp.json) to `.vscode/mcp.json`. VS Code uses a top-level `servers` object, not `mcpServers` |
| ChatGPT (web) | Not supported directly: ChatGPT connects to remote MCP servers, and this server is local (stdio). OpenAI documents Secure MCP Tunnel as a bridge to a private server; Venly does not host a remote MCP server |
| Coding agents without MCP | Install the SDK (`npm install @venlyfinance/sdk`) and point the agent at [AGENTS.md](../../AGENTS.md) and [llms.txt](../../llms.txt) |

Codex config (`~/.codex/config.toml`):

```toml
[mcp_servers.venly-finance]
command = "npx"
args = ["-y", "@venlyfinance/settlement-mcp"]

[mcp_servers.venly-finance.env]
VENLY_ENV = "mock"
```

## Check the connection

Ask the agent: "List the accounts." In mock mode `list_accounts` returns `count: 7` seeded accounts, including "Acme – Main EUR", "Acme – Ops USD" and "Acme – Treasury".

## Read real data (optional)

Reads work in QA, staging and production with credentials. Without the sandbox-write opt-in below, writes and preparation tools refuse outside mock mode.

## Write on a test tenant (optional, QA/staging only)

Add the separate opt-in flag and dedicated tenant test credentials:

```json
{
  "mcpServers": {
    "venly-finance": {
      "command": "npx",
      "args": ["-y", "@venlyfinance/settlement-mcp"],
      "env": {
        "VENLY_ENV": "staging",
        "VENLY_MCP_SANDBOX_WRITES": "true",
        "VENLY_CLIENT_ID": "<dedicated test-tenant id>",
        "VENLY_CLIENT_SECRET": "<dedicated test-tenant secret>"
      }
    }
  }
}
```

Allow-listed writes then execute against that QA/staging tenant. Sandbox writes use test funds only; on QA, stablecoin legs settle on Base Sepolia testnet (observed); staging uses the test network configured for your tenant; fiat rails are simulated; no real money moves. Production always refuses, and `prepare_decision` plus `quote_x402_payment` stay mock-only.

Put credentials in your user-level client config or your shell environment, not in a project file that gets committed. For example, in `~/.cursor/mcp.json` or Claude Desktop's config:

```json
{
  "mcpServers": {
    "venly-finance": {
      "command": "npx",
      "args": ["-y", "@venlyfinance/settlement-mcp"],
      "env": {
        "VENLY_ENV": "staging",
        "VENLY_CLIENT_ID": "your-client-id",
        "VENLY_CLIENT_SECRET": "your-client-secret"
      }
    }
  }
}
```

Keep credentials in your client's config or environment, never in tool arguments. The server refuses credential-shaped tool arguments.

## First prompts to try

- "Use the build_international_account prompt and build an international account demo in mock mode."
- "List the accounts and their balances."
- "Show the EUR IBANs of the account named Acme – Main EUR, with their payment references." (This seeded account is already verified. A newly created account must be verified before it gets an IBAN, and the MCP has no tool that performs verification.)
- "Create a customer and open an account for them, then tell me its verification status."
- "Call quote_x402_payment for a transfer and explain the 402 quote it returns." (`quote_x402_payment` returns a stub quote. It does not execute a payment or move funds.)

Workflow skills for agents: [`settlement-mcp/skills/`](../../settlement-mcp/skills/).

Tool list, resources, prompts and the safety model: [settlement-mcp/README.md](../../settlement-mcp/README.md).
