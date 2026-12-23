# Security Policy

## Supported versions

| Version | Supported |
|---|---|
| 1.x | yes |

## Reporting a vulnerability

Please do not open a public issue for security problems. Use GitHub's
**Security → Report a vulnerability** form on the repository, or email the
maintainer listed on the GitHub profile. Include a description, reproduction
steps, and the affected version. You can expect an acknowledgement within a few
days.

## Threat model notes

Agentloom executes flow files, tool calls, and shell commands that **you**
configure. It is not a sandbox for untrusted models or untrusted flows.

- **Flow files are code.** `agentloom run flow.js` imports arbitrary JavaScript. Only run flows you trust.
- **`fsTools`** confines paths to the configured root and rejects traversal, including absolute paths and `..` escapes. It does not follow or block symlinks that point outside the root; use an OS-level sandbox for hostile content.
- **`shellTool`** runs arbitrary commands in the workspace root. It is off in the CLI unless `--allow-shell` is passed. Output is capped and the process tree is killed on timeout, but the command itself is unrestricted.
- **`httpTool`** restricts URLs to `http(s)` and caps response bytes; it does not block private network addresses. It is off in the CLI unless `--allow-http` is passed.
- **Journal and results** are JSON-serialisable data. Never put secrets into flow inputs or node results if you share journal files.
- **Provider keys** are read from the environment by the CLI and are never written to the journal or trace.

If a boundary above can be bypassed, that is a vulnerability worth reporting.
