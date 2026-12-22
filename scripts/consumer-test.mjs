#!/usr/bin/env node
// Installs the packed SDK into an empty project outside this repository and uses
// it the way a customer does: ESM, CommonJS, and TypeScript with library checks
// on. Every TypeScript example in the README has to compile there too.
//
//   node scripts/consumer-test.mjs [package.tgz]
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "venly-consumer-"));
const run = (command, args, cwd = dir) => execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

try {
  let tarball = process.argv[2] && resolve(process.argv[2]);
  if (!tarball) {
    const [packed] = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", dir], root));
    tarball = join(dir, packed.filename);
  }
  const files = run("tar", ["-tzf", tarball]).trim().split("\n").map((f) => f.replace(/^package\//, ""));
  const unexpected = files.filter((f) => !/^(dist\/|specs\/(finance|fundflow)\.yaml$|package\.json$|README\.md$|AGENTS\.md$|LICENSE$)/.test(f));
  assert.deepEqual(unexpected, [], "the package ships files it should not");

  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "consumer", private: true }));
  run("npm", ["install", tarball, "--ignore-scripts", "--no-audit", "--no-fund"]);
  const installed = JSON.parse(readFileSync(join(dir, "node_modules/@venlyfinance/sdk/package.json"), "utf8"));
  assert.deepEqual(installed.dependencies ?? {}, {}, "the SDK has no runtime dependencies");

  // The defect this release exists for, reproduced from the outside: the API
  // answers a payout with a flat result.
  const program = `
    const fetch = async (url, init) => url.endsWith("/token")
      ? new Response(JSON.stringify({ access_token: "t", expires_in: 300 }))
      : new Response(JSON.stringify({ success: true, result: { id: "p-1", accountId: "acc-1", status: "REQUESTED" } }), { status: 201 });
    const client = new sdk.VenlyFinanceClient({ clientId: "a", clientSecret: "b", baseUrl: "https://api.invalid/v1", tokenUrl: "https://auth.invalid/token", fetch });
    client.payouts.request("acc-1", { payoutRouteId: "r", cryptoAmount: "1.000000000000000001", idempotencyKey: "k" }).then(async (payout) => {
      if (payout.id !== "p-1") throw new Error("payout ID lost");
      if (sdk.payoutState(payout).phase !== "pending") throw new Error("wrong state");
      const mock = new sdk.VenlyFinanceClient({ environment: "mock" });
      if (!(await mock.accounts.list()).items.length) throw new Error("mock is empty");
      console.log(kind + " ok");
    }).catch((e) => { console.error(e); process.exit(1); });`;
  writeFileSync(join(dir, "esm.mjs"), `import * as sdk from "@venlyfinance/sdk"; const kind = "ESM";${program}`);
  writeFileSync(join(dir, "cjs.cjs"), `const sdk = require("@venlyfinance/sdk"); const kind = "CommonJS";${program}`);
  process.stdout.write(run("node", ["esm.mjs"]) + run("node", ["cjs.cjs"]));

  // README examples: each block in its own scope, names it borrows declared once.
  const blocks = [...readFileSync(join(root, "README.md"), "utf8").matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]);
  const imports = new Set();
  const bodies = blocks.map((block, i) => {
    const body = block.replace(/^import \{([^}]*)\} from "@venlyfinance\/sdk";\n/gm, (_, names) => {
      for (const name of names.split(",")) if (name.trim()) imports.add(name.trim());
      return "";
    });
    return `export async function example${i + 1}() {\n${body.replace(/^export /gm, "")}\n}`;
  });
  for (const name of ["VenlyFinanceClient", "FundflowClient", "type CreateFiatTransferInput", "type Party", "type Account", "type VirtualBankAccount", "type Transfer"]) imports.add(name);
  const prelude = `
    declare const process: { env: Record<string, string | undefined> };
    declare const venly: VenlyFinanceClient; declare const fundflow: FundflowClient;
    declare const party: Party; declare const account: Account; declare const eurcIban: VirtualBankAccount; declare const other: Transfer;
    declare const accountId: string; declare const receiverAccountId: string; declare const tenantId: string;
    declare const clientId: string; declare const clientSecret: string; declare const body: CreateFiatTransferInput;
    declare const obligation: { payoutKey: string; amount: string }; declare const route: { id: string };
    declare const queue: { add(key: string, event: object): Promise<void> }; declare const metrics: { record(event: object): void };`;
  writeFileSync(join(dir, "readme.ts"), `import { ${[...imports].join(", ")} } from "@venlyfinance/sdk";\n${prelude}\n${bodies.join("\n")}\n`);
  const tsc = join(root, "node_modules/typescript/bin/tsc");
  for (const [module, moduleResolution] of [["nodenext", "nodenext"], ["esnext", "bundler"]]) {
    // skipLibCheck stays off: broken declarations are the customer's problem otherwise.
    const compilerOptions = { strict: true, noEmit: true, target: "es2022", lib: ["es2022", "dom"], types: [], module, moduleResolution };
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions, files: ["readme.ts"] }));
    try {
      run("node", [tsc, "-p", "."]);
    } catch (error) {
      console.error(error.stdout);
      throw new Error("a README example does not compile");
    }
  }
  console.log(`TypeScript ok: ${blocks.length} README examples, library types checked`);
  console.log(`${installed.name}@${installed.version}: ${files.length} files`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
