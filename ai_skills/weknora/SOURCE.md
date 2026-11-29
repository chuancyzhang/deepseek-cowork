# Source

- Official project: https://github.com/Tencent/WeKnora
- Official MCP guidance: https://github.com/Tencent/WeKnora/blob/main/mcp-server/README.md
- Verified: 2026-11-29. Current upstream recommends the built-in Streamable HTTP endpoint `/mcp/<endpoint_id>`; the standalone Python MCP process is legacy.

Cowork manages the HTTP connection using the endpoint token. The optional skill has no Python server dependency or executable launcher. Existing REST credentials must be reconfigured rather than converted.
