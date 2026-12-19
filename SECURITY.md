# Security Policy

## Reporting a vulnerability

If you discover a security issue in `fexor-code` — a vulnerability in the CLI, a
leaked secret in git history, or a supply-chain concern — please report it
**privately** rather than opening a public issue:

- Open a [GitHub Security Advisory](https://github.com/jennofrie/fexor-code/security/advisories/new) (preferred), or
- Contact the maintainer (**Profexor**) through the repository's contact channels.

Please include reproduction steps and the affected version/commit. You'll get an
acknowledgement as soon as practical; coordinated disclosure is appreciated.

## Scope

`fexor-code` is a source-available fork of Claude Code for local/terminal use.
In scope: the CLI build, the reconstructed feature-flag code, the provider
launchers, and anything that could leak credentials or execute unintended code.

Out of scope: the behavior of the underlying language models, the upstream
Anthropic services, and third-party model providers (DeepSeek, Alibaba, OpenAI,
AWS, Google) — report those to their respective vendors.

## Secret hygiene

- Keep real credentials out of source, logs, fixtures and bug reports. Git ignore rules alone cannot prevent disclosure.
- Both Flash launchers resolve credentials locally. See [profile settings](docs/FLASH-CACHE.md#credentials-and-profile-settings) for variable names and storage locations. Unix key files must be regular, non-symlink files with mode `0600`. Restrict Windows key file access to the current account.
- The optional loopback proxy keeps a limited number of completed responses in process memory for local replay. Model requests still reach the selected provider. Use synthetic requests for tests.
- If a secret is ever committed, treat it as compromised: rotate it immediately,
  then scrub history. Do not rely on a later deletion commit alone.

Persistent workflows save plaintext worker answers and attempt state under the selected profile. Use `--no-session-persistence` on `workflow run` for in-memory work. Keep journals and private output out of bug reports. See [workflow storage](docs/WORKFLOWS.md#recover-after-an-interruption).

## Supply-chain hygiene

- Install with `bun install --frozen-lockfile` so `bun.lock` is the source of truth.
- Prefer reviewing lockfile diffs in PRs the same way you review source changes.
- Do not vend unsigned third-party binaries into `scripts/` or `assets/`.
- Treat MCP servers and auto-approval modes as part of the trust boundary — only
  enable ones you have reviewed.

## Safe-use note

This fork changes the upstream prompt-level guardrails. The model and provider retain their own behavior. The Flash launchers can append `prompts/autonomy-system-prompt.md`. Review the active profile, permissions and connected tools before running unattended, particularly when using broad permissions or untrusted MCP servers.

---

Maintained by **Profexor**.
