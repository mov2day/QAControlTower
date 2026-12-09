# Web access and MCP access: implementation plan

Status: steps 1 to 4, 6 and 7 built on 22 November 2026; step 5 is a spike (passed) with the Codex web stage not built; nothing committed. Written 22 November 2026 after a review of network policy and MCP
handling across OpenCode, Claude Code and Codex.

## Decisions taken in this plan

- Codex web access is a **spike first** (step 5). Until it passes, Codex stays "no web" and the UI says so.
- Importing from the person's own `~/.codex` is **list-only**: servers are shown as available, never run in a Tower run.
  This keeps the existing rule that nothing of the person's Codex setup applies to a Tower run.
- Nothing is enabled automatically. A discovered server is "available, not granted" until a person grants it.

## Findings this plan fixes

| # | Finding | Where |
|---|---------|-------|
| W1 | URL rules are globs over the raw string; `*` spans `/`, so `https://*.example.com/*` can match `https://evil.com/x.example.com/` | `server/assets/control-tower/core.js` (`matchCommand`, used for `webfetch`) |
| W2 | Whole-site allow needs hand-typed patterns; `*://x.com/*` is dropped by the Claude compiler | `server/runtime/claude-code/compile.ts` `domainOf` |
| W3 | `WebFetch(domain:*.x.com)` validity unverified; no redirect re-check on any runtime | Claude compile, hook |
| W4 | Codex has no web-reader; web and network are off, and the UI does not say so | `server/runtime/codex/compile.ts`, `capabilities.ts` G10 |
| W5 | Org `allowedHosts` not expressed for Claude Code managed settings | `managed-settings.ts` |
| W6 | Web-reader allowlist is empty by default | `catalog.ts`, `templates.ts`, `AgentEditor.tsx` |
| M1 | Codex MCP discovery reads the Tower's own home, so the person's servers never appear; tools always `[]` | `codex/adapter.ts`, `driver-home.ts` |
| M2 | Claude discovery misses plugin and managed servers; remote servers not listed | `claude-code/mcp-config.ts` (uncommitted) |
| M3 | OpenCode lists tools for local servers only | `server/mcp.ts` |
| M4 | Grant UI is a flat checkbox list: no server toggle, no read-only switch, no source or runtime indicator | `McpAccessPanel.tsx` |

## Steps

Each step ships on its own and ends with `pnpm typecheck`, `pnpm test` and the listed checks.

### 1. Destination model and parsed-host matcher (W1, W2, part of W3)

- Add `Destination { host, scheme?, port?, pathPrefix? }` next to `PatternPolicy` in `src/types.ts` and `server/schemas.ts`.
  `host` is exact or `*.domain`; a host-only entry covers the whole site.
- One shared matcher (a single module used by the plugin, the Claude hook and the server) that parses the URL
  with `new URL`, lower-cases and punycode-normalises the host, rejects userinfo, and compares host, scheme, port
  and path prefix. `*.domain` matches subdomains only, never the bare domain unless listed.
- Migration: existing `webfetch.allow` patterns convert to destinations on load (`https://h/*` becomes host `h`);
  an unconvertible pattern is kept as a legacy entry and flagged in the UI, never silently dropped.
- Policy hash and signed policy include destinations; old policies still verify.
- Tests: spoof cases (`https://evil.com/x.example.com/`, `https://a.example.com@evil.com/`, `example.com.evil.com`,
  port and scheme mismatch, uppercase, IDN), migration round trip, hash stability for unchanged bindings.

### 2. Enforcement on every hop (W3)

- OpenCode plugin and Claude hook call the shared matcher for `webfetch`. Redirect targets are re-checked: where a
  runtime cannot intercept a redirect, the web-reader prompt tells it to refetch the new URL, which passes the hook.
- Claude compile emits `WebFetch(domain:host)` only for exact hosts; wildcard destinations rely on the hook and
  produce a documented warning. A short live check (`pnpm verify:web` extended) settles whether Claude accepts
  wildcard domains; if it does, emit them.
- Org `allowedHosts` becomes destinations and stays an upper bound (`narrowWeb` intersects on host). Update the
  managed-settings note to say what is and is not enforced.

### 3. "Allowed sites" UI (W2, W6)

- Replace the webfetch `RulesEditor` with a sites list: add-site field, scope choice when a full URL is pasted
  (this page, this section, whole site), per-site remove, a locked layer for org entries, and the existing "try a
  URL" probe running the shared matcher.
- Optional site packs (for example the framework docs the built-in skills cite) added with one click, never by default.
- Update `ProbePanel`, `EffectivePermissions` and `policy-diff` wording; the old warning in `AgentEditor` links to the new list.
- Playwright e2e: add a site, probe allowed and denied URLs, org entry shows locked.

### 4. MCP discovery from real sources (M1 partial, M2, M3)

- Claude: extend `readClaudeMcpConfigs` with plugin and managed sources; finish and commit the in-progress
  `mcp-config.ts` work and its test first.
- Codex: a separate list-only read of the person's `~/.codex/config.toml` `mcp_servers` (never written, never run),
  merged with the Tower-home and repository `.codex/` servers. Each server carries `source` (`user`, `project`,
  `tower`, `plugin`).
- `McpServerInfo` gains `source` and `refreshedAt`. Discovery results are cached per repository with a refresh button.
- Tool listing: stdio via `tools/list` as today; remote servers attempt a listing only where the runtime exposes
  the person's saved auth, otherwise the manual path stays and says why.
- Tests: fixtures for each source, precedence, and that a list-only Codex server is never added to the Tower home config.

### 5. Codex web-reader spike (W4)

**Result (22 November 2026, Codex 0.165.0, macOS): passed for host allowlists; see the findings below the steps.**

- Time-boxed spike in `scripts/spikes/`: can a Tower Codex stage reach only an allowlisted host set, using Codex's
  host network policy (`NetworkPolicyAmendment`) or a sandbox network allowlist, with Codex 0.165.0 on macOS?
- Pass: add a Codex web-reader stage with the destination list and move G10 to `configured` or better with evidence.
  Fail: keep network off, add a visible "no web in Codex" note to the agent editor and Runtime tab, record the result in `capabilities.ts`.

### 6. MCP grant UI (M4)

- One row per server: master toggle, read-only-only switch, granted count, source badge, last refreshed. Expanding
  shows tools with the read or write badge and the stage chips.
- "Available, not granted" state for discovered servers; granting a Codex list-only server shows that it is not
  usable in Tower runs until the Codex decision is revisited.
- Keep the existing data model (`McpAccess`) so no migration is needed. e2e covers toggle, read-only switch, refresh.

### 7. Capability table and docs

- Update `capabilities.ts` G10 entries and the Codex MCP warnings; update `docs/status.md` and the runtime docs.
- Record the verified Claude wildcard behaviour and the Codex spike result.

## Order and dependencies

1 then 2 then 3 are sequential (model, enforcement, UI). 4 is independent and can run in parallel with 1 to 3.
5 is independent. 6 needs 4. 7 is last.

## Risks

- Changing `PatternPolicy` for web alters the config hash; old published bindings must keep verifying (covered by the migration tests).
- Claude Code may refuse or ignore wildcard domains; the hook is then the only enforcement, which is already the design for the web-reader.
- Codex host policy may need approval prompts that a headless run cannot answer; the spike must test unattended.

## Step 5 spike result

Script: `scripts/spikes/codex-network-allowlist.mjs` (no model; `codex sandbox`). A live `codex exec` turn with
`approval_policy = "never"` and the same profile also behaved the same way.

A permission profile with `[permissions.<id>.network] enabled = true` and `[permissions.<id>.network.domains]`
(`"host" = "allow"`), plus `features.network_proxy = true`, gives:

- The allowed host answered over https and http; every other host got `CONNECT tunnel failed, response 403`. In the
  live turn the model was told "Network access was blocked because the domain is not on the allowlist". No approval
  prompt appeared, so an unattended run works.
- A path or query containing the allowed host did not help (`https://other/<allowed>/`).
- `--noproxy '*'` and a raw socket could not get out: the sandbox blocks direct connections.
- `"*.example.com"` allows subdomains and refuses the bare domain, matching the Tower matcher. A bare `"*"` deny
  entry is rejected by Codex ("allowed exact hosts or scoped wildcards"); an allowlist needs no catch-all.

Limits: host level only (no path, port or scheme narrowing); the feature is flagged experimental; Codex has no
fetch tool, so web access is a shell command such as `curl`, and the reply is the model's own reading of raw
content, not a quarantined reader's sanitised JSON; the Codex app and IDE and Linux are untested. Written into
`.codex/config.toml` for a manual session it also lets any command in that session reach the listed hosts.

Consequence for the plan: a Codex Research stage can be given a host allowlist per stage profile, but that is not
a quarantined web-reader. To keep the Tower's guarantee, the profile belongs only to a dedicated web-reader stage
whose reply is sanitised, with every other stage keeping the network off. That is a design step (new stage plumbing
in the Codex driver) and is not started.

## Build notes (22 November 2026)

- Step 1: rules stay pattern strings, parsed as destinations when matched (`matchUrl`, `parseDestination` in
  `server/assets/control-tower/core.js`), so no config hash changed.
- Step 2: Claude Code accepts `WebFetch(domain:*.example.com)` (2.1.316: subdomains yes, bare domain and other
  sites refused), so wildcard hosts get a domain rule; only a catch-all gets the plain `WebFetch` rule. Redirect
  re-checking was not added: a prompt change breaks the compiled-output golden test and flags every binding as edited,
  and OpenCode follows redirects inside its own fetch where the plugin cannot see them.
- Step 3: the sites list extends `RulesEditor` rather than adding a new component. No e2e test yet.
- Step 4: the person's `~/.codex` servers are listed with `grantable: false`.
- Step 6: no e2e test yet.

## Spike: loading a Codex plugin whole into the Tower's home (22 November 2026, Codex 0.165.0, macOS)

`scripts/spikes/codex-plugin-install.mjs` (no model, no sign-in) builds a throwaway local marketplace with one plugin
(a skill and an MCP server) and drives `codex app-server` in a temporary `CODEX_HOME`.

- **Passed.** `marketplace/add` (a local path) then `plugin/install { pluginName, marketplacePath }` leaves
  `[marketplaces.<m>]` and `[plugins."<p>@<m>"] enabled = true` in that home's `config.toml`, a copy under
  `plugins/cache`, `plugin/installed` reports it installed and enabled, and `skills/list` shows its skills as
  `<plugin>:<skill>`. Nothing in the person's `~/.codex` is read or written.
- Productising it: at publish, for each allowed Codex plugin, add its marketplace and install it into the Tower's
  home (from the marketplace path in the person's `config.toml`), record its namespaced skills in `pluginAccess`
  as for Claude Code, and let the Codex policy name them. Hooks and agents come with the plugin.
- Side finding: `skills/list` in the Tower's home also returned the person's own `~/.agents/skills` (scope `user`)
  and the app's system skills. The Tower's home does not isolate those; worth a separate look.

### Built (22 November 2026)

- Codex reserves its own marketplace names (`openai-curated` and others), which `marketplace/add` refuses from a
  path. Each allowed plugin is therefore installed through a Tower-owned marketplace `ct-<name>` under
  `tower-marketplaces/` in the Tower's home, holding a link to the plugin's folder; Codex copies it on install.
  Checked live with the real `github@openai-curated`: its four skills appear as `github:*` in a throwaway Tower home and
  the person's `~/.codex/config.toml` is byte-identical afterwards.
- The driver writes `[marketplaces.*]` and `[plugins."id"] enabled = true` for the repository's allowed plugins into
  the Tower home's `config.toml` each time it starts that repository's server. The home is shared, so the plugin set
  is that of the repository whose server started last.
- A plugin's own MCP servers come with it and are not limited by tool-level grants. Codex does not yet run the
  Tower's hook, so nothing screens what they return on this runtime.
- Install problems (marketplace not found, non-local plugin, Codex refusing) leave the plugin out; the reasons are
  returned by `installTowerPlugins` but are not yet shown in the UI.

## Spike: account connectors in a Tower-driven Claude Code run (22 November 2026, Claude Code, macOS)

Method: `claude -p` with `--setting-sources ""`, asking the model to run ToolSearch for "atlassian jira".

- With `--strict-mcp-config` and an empty `--mcp-config`: no connector tools (NONE).
- Without `--strict-mcp-config`: `mcp__claude_ai_Atlassian_MCP__getJiraIssue`, `createJiraIssue` and others are offered. So
  the strict filter is what hides account connectors, and dropping it is enough; no setting source is needed.
- Built: the MCP list shows account connectors (`claude mcp list`) as grantable servers named `claude_ai_<Name>`, granted by
  naming tools (their tools cannot be listed without a model call). The launch drops `--strict-mcp-config` only when the
  binding grants one. Not verified: that an ungranted tool of another server is denied in that mode (permissions are
  deny-by-default under `dontAsk` and the Tower hook decides MCP calls, but this was not run end to end).
- Codex apps: not attempted. They arrive through their plugin, and the Tower's home needs its own ChatGPT login.
- Finding: Claude Code reports `~/.claude/settings.json` as "Invalid or malformed JSON" when it holds `//` comments and then
  ignores the whole file. Discovery now reads settings strictly, as Claude Code does.
