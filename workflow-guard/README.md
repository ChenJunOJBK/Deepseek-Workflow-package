# dsh-workflow-guard

Brings the most useful Claude Code Hook behaviors to DeepSeek Harness: **deterministic blocking of catastrophic shell commands, syntax-error feedback after edits, a verification gate before a turn stops**, plus **shared conventions injected into every session** (advisory). The first three run on host lifecycle seams, not model judgment or prompt wording; the fourth carries default working habits with the plugin.

## The four mechanisms

| Mechanism | Seam | Trigger | Behavior |
| --- | --- | --- | --- |
| Command guard | `tools/pre-execute` | shell command matches a deny/ask rule | `deny` aborts the call; `ask` goes to the host approval UI |
| Edit quick-check | `tools/post-execute` | edited JS/CJS/MJS/JSON fails `node --check` | `block` feeds the checker output back to the model |
| Turn-stop gate | `agent/turn-stopping` | files changed, tests not run, test command found | `steer` asks for tests, at most 2 times per turn |
| Convention injection | `agent/created` | a new session is created | injects the shared conventions once (disable or override) |

Prompt-only guards rely on the model complying. The first three seams are awaited by the host and a plugin denial terminates the call, so the model cannot talk its way past them. Convention injection is advisory: it fills in defaults for an "install and go" machine.

## Install

Recommended: use DSH's `plugin_manager` tool with `install_bundle`, passing the **absolute path** of this directory as `target` (for example `D:\\chenjun\\DeepSeekWork\\dsh-plugins\\workflow-guard`). Wait for the result to report `application: applied`, then restart DSH.

CLI alternative (forwards to pnpm):

```powershell
dsh plugin --profile desktop add "D:\\chenjun\\DeepSeekWork\\dsh-plugins\\workflow-guard"
```

Verify: `plugin_manager list_plugins` shows `dsh-workflow-guard` as applied; `rm -rf /` is denied; a JS file with a syntax error gets feedback; ending a turn after edits asks for tests; asking a fresh session "which system rules did you receive" lists the shared conventions.

### Distributing only the tgz

The plugin can be packed into a single `dsh-workflow-guard-<version>.tgz` and installed on any machine that has DSH:

1. Run `npm pack` in the plugin directory and copy the tgz to the target machine.
2. Use `plugin_manager install_bundle` with the **absolute path** of the tgz as `target` (verified on 0.2.2-rc.5: it replaces the previous link install in place). If that DSH version does not accept a tgz, fall back to `pnpm add file:<tgz>` inside the profile directory and add `dsh-workflow-guard` to `dsh.profile.bundles`.
3. Restart DSH and walk through the checks above.

The tgz excludes `test/`; the plugin has no third-party runtime dependencies.

## Configuration

Edit through the plugin detail page or `plugin_manager set_plugin`. `cordis.patch.yml` holds the install-time defaults.

| Field | Default | Meaning |
| --- | --- | --- |
| `mode` | `enforce` | `enforce`, `advise` (log only), `off` |
| `failOpen` | `true` | internal errors allow the call through |
| `excludeGlobs` | node_modules/.git/dist/build/coverage/.tmp | no quick-check inside these |
| `rules.deny` | 10 catastrophic rules | providing a list replaces the defaults |
| `rules.ask` | 9 costly rules | same |
| `conventions.enabled` | `true` | inject shared conventions into new sessions |
| `conventions.text` | empty (built-in 10 rules) | replaces the injected text |
| `conventions.maxChars` | `6000` | injected text cap, truncated beyond it |
| `quickCheck.enabled` | `true` | syntax check after edits |
| `quickCheck.timeoutMs` | `8000` | per-file timeout |
| `turnStop.enabled` | `true` | verification gate |
| `turnStop.maxSteers` | `2` | corrections per turn, 1–5 |
| `turnStop.command` | empty (auto-detect) | overrides test command detection |

```yaml
config:
  mode: enforce
  conventions:
    enabled: true
    maxChars: 6000
  turnStop:
    maxSteers: 2
  rules:
    deny:
      - id: my-protected-dir
        pattern: '\\bdel\\s+/[sqf]\\s+D:\\\\data\\b'
        reason:
          zh: 禁止删除受保护数据目录
          en: Deleting the protected data directory is forbidden
```

## Shared conventions

On `agent/created` the plugin injects one model-facing context message with ten default conventions: plan before acting, minimal diff, Chinese comments, verify after edits, never fake a pass, confirm dangerous commands first, report failures honestly, answer in the user's language, no unauthorized git operations, and never delete user files or evidence. The text opens by stating that a project's `AGENTS.md` / `CLAUDE.md` wins on conflict.

This makes a plugin-only machine behave sensibly by default, but it is **advisory** and does not replace project rules or the three deterministic seams.

- Disable: `conventions.enabled: false` (or `conventions: false`).
- Replace: put your own text in `conventions.text`.
- Cap: `conventions.maxChars` (default 6000 characters; longer text is truncated with a notice).

## Default rules

**Deny**: `rm -rf /`, `rm -rf ~`, `rm -rf $HOME`, `rm -rf C:\\` (including `--no-preserve-root` variants), PowerShell recursive root delete, `rd /s /q C:\\`, `format`, `mkfs`, raw-disk `dd`, `bcdedit`, `cipher /w`, `chmod -R 777 /`, fork bombs.

**Ask**: `git push --force` (`--force-with-lease` and `--force-if-includes` exempt), `git reset --hard`, `git clean -fdx`, `git branch -D`, package `publish`, `DROP/TRUNCATE TABLE/DATABASE`, reboot/shutdown, `diskpart`, global installs.

## False positives and rollback

- Observe only: `mode: advise`.
- Disable: `mode: off`.
- Replace one rule class: provide the full list in `rules.deny` (partial merging is intentionally not supported).
- Uninstall: disable through `plugin_manager set_plugin`, or remove the bundle and restart.

Known false positive: the regex scans the whole command text, so `echo "rm -rf /"` matches even though nothing is executed. Narrow the rule or run in `advise` while tuning.

## Limits

- Only `arguments.command` is inspected; `script_path` and script contents are not read.
- Arbitrary-code tools such as `run_code` cannot be statically judged.
- The quick check is syntax-only, not types, logic or tests.
- If the checker binary cannot start (restricted sandbox, missing node), the check is skipped and logged rather than reported as a syntax error.
- The turn-stop gate only fires when the workspace root `package.json` has a non-empty `scripts.test`.
- Per-agent pending state lives in memory and resets when DSH restarts.
- Rules are regexes, not a shell parser; quoting and expansion can bypass them.
- Convention injection is advisory; the model may ignore it and it does not replace a project `AGENTS.md`.
- Injection adds roughly 500 characters (≈400–600 tokens) per new session; turn it off with `conventions.enabled: false`.

## Tests

```powershell
npm test
```

Runs `node --test --test-isolation=none "test/*.test.mjs"` — 37 cases covering rule hits/false positives, tool recognition, config fallback, the per-turn steer cap and convention injection.

## License

MIT. Chinese version: [README.zh.md](./README.zh.md).
