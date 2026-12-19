# Fexor Code glossary

For active commands, source locations and tests, start with the [project map](docs/agents/domain.md).

## Stable terms

**Tool** — a capability the model can invoke during a turn. Declared as a typed
input schema; executed by the harness; the result is fed back into the
conversation. Examples: `Read`, `Edit`, `Bash`, `Grep`, `Agent`.

**Turn loop** — the cycle of _send messages to model → stream response →
dispatch tool calls → return tool results → repeat_ until the turn ends. The
spine of the harness. (Lives in `src/query.ts` today.)

**Session** — one conversation instance: its message history, accumulated tool
results, permission decisions, and UI state.

**Subagent** — an agent spawned inside a turn, with its own session and context
budget, dispatched to do isolated work and return a single result. Typed
(`general-purpose`, `Explore`, `Plan`, ...) and may run isolated in a worktree.

**Worktree** — an isolated git worktree a subagent can operate in, so its
changes don't touch the main working tree.

**Hook** — a lifecycle callback the harness executes on a specific event
(`UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`, ...). May run a shell
command, an LLM prompt, or an HTTP call; may block (exit 2) or observe.

**PermissionMode** — the gating posture for tool approvals: `default`,
`acceptEdits`, `bypassPermissions`, `dontAsk`, `plan`, plus `auto` when the
transcript classifier is compiled. Determines whether a tool run prompts the
user, auto-approves, or is denied.

**MCP server** — a Model Context Protocol server the harness connects to
(stdio / SSE / HTTP / WebSocket) to expose extra tools, resources, or prompts.

**Skill** — instructions or tools exposed through the skill system. Sources include local project files, installed plugins and MCP servers. Modern MCP skills can defer loading the body until invocation.

**Compaction** — summarizing and dropping older context when a session
approaches the model's context limit, preserving key facts in a synthetic
boundary message.

**Snip** — removal of a selected history range. Compaction summarizes earlier context and may run manually or automatically.

**Feature flag** — a compile-time `feature('NAME')` macro that gates
experimental code in or out of a build.

## Profiles and accounting

**Provider** — the service processing a model request. Multiple providers can expose related models or accept the same Messages format. The SDK transport alone cannot identify the billing service.

**Profile** — a launcher configuration combining a provider endpoint, model, defaults, credential lookup and configuration directory. The two Flash profiles have separate balances and caches.

**Model** — the identifier and capabilities selected within a profile. A model alias can change its underlying release. Check the [wire identifiers](docs/FLASH-CACHE.md#which-provider-is-active) for each profile.

**Prefix cache hit** — the provider reports that it reused an earlier input prefix. The provider can still charge for cached input.

**Local replay** — the selected proxy returns an earlier complete reply for a matching request. A concurrent follower can also wait for the original request. Neither path starts another generation for that follower.

## Workflows

**Workflow** — a bounded sequence of operations on a list of strings. Local transforms need no model. A map stage starts one read-only worker per remaining item that needs a result.

**Worker** — a single-turn CLI process in a workflow. Workflow capacity is separate from ordinary subagent and tool limits.

**Journal** — local SQLite records for a persistent workflow, including attempts and confirmed answers. An unknown outcome requires a deliberate retry decision. Resuming a journal recovers confirmed work at item boundaries.
