# Security policy

## Report a vulnerability

Please do not open a public issue for a security problem.

Please report it privately. If this repository shows **Report a vulnerability** under its [Security tab](https://github.com/Venly/venly-settlement-sdk/security), use that. Otherwise contact Venly Finance through https://venlyfinance.com/contact and say that the report concerns the SDK or MCP repository. Include the package and version, the steps to reproduce, and the impact you see.


## Supported versions

Please use the latest published version of each package on npm: `@venlyfinance/sdk`, `@venlyfinance/settlement-mcp` and `@venlyfinance/react`. Security fixes are made against the latest version.

## Handling credentials

- `clientSecret` belongs on your server. `@venlyfinance/react` throws if it is placed in browser code; browser apps call your own backend through `proxyClientOptions()`.
- The MCP reads credentials from environment variables, never logs them, and refuses credential-shaped tool arguments.
- The MCP's write and preparation tools run only in mock mode and refuse any non-mock target.
