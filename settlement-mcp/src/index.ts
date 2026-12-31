#!/usr/bin/env node
/**
 * Entry point. Builds the server over the official Venly Finance SDK and
 * connects it over stdio. Reads work in every environment. Writes execute
 * in mock by default, or against QA/staging under the opt-in sandbox-write
 * profile (VENLY_MCP_SANDBOX_WRITES=true with dedicated tenant test
 * credentials); production writes always refuse. Credential-shaped and
 * unexpected parameters refuse on every plane - enforced in code
 * (src/safety.ts), not a policy note.
 *
 * Credentials are read from env inside SdkVenlyClient and never logged.
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";
import { SdkVenlyClient } from "./client/sdk-client.js";
import { BASE_URL_VARS, sandboxWriteActive } from "./safety.js";
import { sandboxWritesEnabled } from "./constants.js";

async function main(): Promise<void> {
  const client = SdkVenlyClient.fromEnv(process.env);
  const server = createServer({ client, env: process.env });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Log to stderr only (stdout is the MCP channel). No credentials here.
  // The banner states what writes actually do in THIS environment - wording is
  // the agent's safety surface, so it must match observed behavior exactly.
  const overrides = BASE_URL_VARS.filter((key) => Boolean(process.env[key]));
  const credentials = Boolean(process.env.VENLY_CLIENT_ID && process.env.VENLY_CLIENT_SECRET);
  const profileReady =
    sandboxWriteActive(process.env) && credentials && overrides.length === 0;
  const writeState =
    client.environment === "mock"
      ? "write/prepare tools execute against local fixtures - no network, no credentials, nothing real"
      : profileReady
        ? "sandbox-write profile ON: allow-listed write tools execute against " + client.environment + " with the configured test credentials; prepare_decision and quote_x402_payment stay mock-only"
        : sandboxWritesEnabled(process.env) && (client.environment === "qa" || client.environment === "staging")
          ? "sandbox-write profile requested but write/prepare tools REFUSE this target until dedicated tenant test credentials are set and base-URL overrides are unset (reads remain available)"
          : "write/prepare tools REFUSE this non-sandbox target (reads remain available); run with VENLY_ENV=mock to execute them";
  process.stderr.write(`venly-finance-mcp started in ${client.environment}. ${writeState}.\n`);
}

const argv = process.argv.slice(2);
if (argv[0] === "review") {
  // Design-audit CLI mode: `... review "src/**/*.tsx"`. Dynamic import so the
  // MCP/SDK path is never touched; MCP hosts launch with zero args, so plain
  // startup is unchanged.
  import("./review-cli.js")
    .then(({ runReviewCli }) => runReviewCli(argv.slice(1)))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`Fatal: ${(err as Error).message}\n`);
      process.exit(2);
    });
} else if (argv[0] === "verify") {
  import("./verify-cli.js")
    .then(({ runVerifyCli }) => runVerifyCli(argv.slice(1)))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`Fatal: ${(err as Error).message}\n`);
      process.exit(2);
    });
} else {
  main().catch((err) => {
    process.stderr.write(`Fatal: ${(err as Error).message}\n`);
    process.exit(1);
  });
}
