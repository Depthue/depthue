# Contributing

Issues are welcome: a file that does not read, a result that is wrong, a message that is unclear. Attach the smallest model that shows it if you can share it.

- `src/` and `test/` are the command line and the MCP server. Pull requests are welcome there.
- `kernel/` is generated from Depthue Studio, the browser workspace this tool shares its engine with. It is replaced on every export, so a change made here would be lost. Open an issue instead and it is fixed in Studio, then exported.
- `npm test` builds `dist/` and runs every check, the hostile inputs and the MCP server included. It must pass.
