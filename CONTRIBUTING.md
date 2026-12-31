# Contributing

Thanks for helping improve the Venly Finance SDK and MCP.

## Report a problem or ask a question

Open an issue with the template that fits: bug report or feature request. Include the package and version (`npm ls @venlyfinance/sdk @venlyfinance/settlement-mcp @venlyfinance/react`), Node version, and whether you were in mock, staging or production. Never paste client secrets, tokens or customer data.

Security problems: see [SECURITY.md](SECURITY.md). Do not open a public issue for them.

## Work on the code

```bash
git clone https://github.com/Venly/venly-settlement-sdk.git
cd venly-settlement-sdk
npm ci
npm run build
npm test                  # SDK: build + node:test, mocked fetch, no network
npm run test:consumer     # packs the SDK, installs it in an empty project, compiles the README examples
```

The other packages have their own suites:

```bash
cd react && npm ci && npm test
cd ../settlement-mcp && npm ci && npm test
cd ../ui && npm ci && npm test
```

## Pull requests

- Keep a change to one concern, and add or adjust a test that fails without it.
- Update the package README and CHANGELOG when behaviour changes.
- Every TypeScript example in the root README is compiled by `npm run test:consumer`, so keep examples correct.
- `AGENTS.md` is copied into `react/`, `settlement-mcp/` and `ui/registry/` by `scripts/sync-agents-md.mjs`. Edit the root file and run the script.
- The generated registry under `ui/r/` must match `ui/registry/`. CI fails on drift.
- The SDK is generated from the vendored API contract. See [docs/contract.md](docs/contract.md) before changing generated code.

## Releases

Maintainers publish from the Actions tab with the `publish` workflow. It runs the tests, publishes any package whose version is new, and lists a new MCP version in the official MCP Registry.
