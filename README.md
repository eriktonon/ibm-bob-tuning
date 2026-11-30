# IBM Bob Tuning (`PE-AGENTS-IBM` Edition)

Standalone, cross-platform tuning kit exclusively built for **IBM Bob IDE v2.1.0+** (`bob-code`), engineered from static analysis of Bob's actual configuration loaders, `ApprovalEngine`, `WorkspaceAgentsManager`, `WorkspaceModeManager`, and `McpConfigManager`.

Zero clutter from other IDEs. Zero hardcoded user paths. Works on **Windows, macOS, and Linux** — using either the native Rust CLI (`bob-tuner`) or the built-in zero-dependency Node.js fallback (`scripts/bob-sync.mjs`) when Cargo is not installed (e.g., locked corporate laptops).

---

## What This Tuning Fixes in IBM Bob v2.1.0+

| Bottleneck in Stock IBM Bob | Root Cause Found in `bob-code` | Fix Applied by This Repo |
|---|---|---|
| **Constant Approval Popups** | Default `allowed_permissions` is `["read"]` only; `allowedExecutors` only allows 15 read-only commands and matches exact word prefixes (`Bvs`/`Uvs`). | **Safe Turbo Mode:** Enables all 9 permission groups (`read`, `edit`, `execute`, `mcp`, `skill`, `todo`, `subtask`, `subagent`, `mode`), **156** 1-word dev prefixes (`npm`, `node`, `cargo`, `git`, `python`, `go`, `dotnet`, `docker`, `kubectl`, `mkdir`, etc.) + **40** longer-prefix destructive deny rules (`rm -rf`, `git push --force`, `git reset --hard`, `npm publish`, `cargo publish`, `terraform destroy`, `kubectl delete`, `DROP TABLE`, etc.), keeping `isCommandSecurityEnabled: true`. |
| **Cluttered Mode Picker & Broken Subagents** | Dumping dozens of modes into the narrow `w-48` dropdown ruins UX; Bob's `parseAgentFile` (`TFi`) does not strip quotes from `name:`, ignores `tools:`, requires YAML block-list `groups:`, and only reads `<workspace>/.bob/agents/*.md`. | **2-Layer Architecture:** **7 curated executive modes** in `~/.bob/settings/custom_modes.yaml` (or all 23 via `--all-modes`) + **23 PE-AGENTS-IBM specialists** compiled into `<workspace>/.bob/agents/*.md` matching Bob's exact `TFi` parser (`model: premium`, `maxTurns: 50`, `allowForkContext: true`, `## Output Constraints`). |
| **Weak Subagent / Model Tier Fallback** | Built-in `explore` subagent forces `model: explorer`, and production `MODEL_TIERS` collapses `fast/premium/ultra` to `premium-ide` while hiding the UI picker (`getVisibleTiers(false)` returns 1 tier -> `ModelPicker` renders `null`); however `HarnessSession` honors `session.model` in `~/.bob/settings/settings.json` for entitled gateway `model_name`s. | Pins **100% of custom subagents to `model: premium`**, omits `session.model` by default so stock `premium-ide` is used cleanly, exposes `bob-tuner models` (`--from-file` / `--live`) to inspect entitled `GET /inference/v1/model/info` catalog entries, and provides `set-model <model_name\|default>` with automatic SHA-256 backup. |
| **Missing Global MCPs & Auto-Approve** | Global MCPs live in `~/.bob/settings/mcp.json` (not `.vscode/mcp.json`), Bob does **not** expand `${VAR}`, and MCP auto-approval requires per-tool `alwaysAllow`. | Generates `~/.bob/settings/mcp.json` with verified absolute host paths, zero `${VAR}`, and read-only `alwaysAllow` lists: standalone `pe-agents-ibm` MCP (Rust native or zero-deps Node fallback) + auto-detected `rea`, `chrome-devtools`, and `gopls` (while automatically pruning deprecated/404 `@modelcontextprotocol/server-fetch` entries). |
| **Missing Global Rules & Skills** | `~/.bob/rules/` and `~/.bob/skills/` start empty. | Installs `rules/00-pe-agents-global.md` and syncs **47** curated software engineering, SRE, security, IBM Carbon v11, and reverse-engineering skills to `~/.bob/skills/`. |

---

## Quick Start (1 Command)

### Option 1 — Let Any AI Install It for You
Clone this repository on the target computer and prompt your AI assistant:

> **Prompt:** `Read INSTALL_FOR_AI.md and execute the complete IBM Bob tuning installation on this computer, including compiling .bob/agents for my current project workspace.`

### Option 2 — Direct Terminal Install

**Windows (PowerShell):**
```powershell
git clone https://github.com/eriktonon/ibm-bob-tuning.git
cd ibm-bob-tuning
.\scripts\install.ps1 -Workspace "C:\path\to\your\project"
```

**macOS / Linux (Bash):**
```bash
git clone https://github.com/eriktonon/ibm-bob-tuning.git
cd ibm-bob-tuning
./scripts/install.sh --workspace "/path/to/your/project"
```

> **Note:** On Windows, `install.ps1` automatically adds `%USERPROFILE%\.cargo\bin` to `PATH`, auto-bootstraps a self-contained Rust GNU toolchain (`x86_64-pc-windows-gnu` + `llvm-tools`, without requiring 4.5 GB Visual Studio C++ Build Tools) when `cargo` is missing, compiles `bob-tuner.exe`, and installs it globally into `%USERPROFILE%\.cargo\bin\bob-tuner.exe` so `bob-tuner` works from any folder. On macOS/Linux, `install.sh` installs `bob-tuner` globally into `~/.local/bin/bob-tuner` (using the native Rust binary when `cargo` is available, or a zero-dependency Node.js CLI wrapper when `cargo` is missing or `--skip-rust` is passed) and persists `~/.local/bin` in your shell profile (`~/.zshrc`, `~/.bash_profile`, or `~/.bashrc`) when needed.

### Final Step Inside IBM Bob IDE
1. Press `Ctrl+Shift+P` (or `Cmd+Shift+P` on macOS) → **`Developer: Reload Window`** (initializes the newly registered global MCP servers).
2. Open a new chat (`+`) — **`PE-AGENTS-IBM Orquestrador`** is now your default mode.

---

## CLI Commands Reference

Once installed, `bob-tuner` is available globally (`%USERPROFILE%\.cargo\bin` on Windows, `~/.local/bin` on macOS/Linux) and records the repository location in `~/.bob/settings/.repo-root` + `BOB_TUNING_REPO`, so you can run it from **any directory** (or use `node scripts/bob-sync.mjs` from the repository root):

```bash
# Audit current IBM Bob configuration (works from any directory)
bob-tuner status --workspace "/path/to/project"

# Apply full tuning (automatic SHA-256 backup in ~/.bob/settings/backups/)
bob-tuner sync --workspace "/path/to/project"

# Optional: expose all 23 modes in the dropdown instead of the 7 curated executive modes
bob-tuner sync --all-modes --workspace "/path/to/project"

# Inspect IBM Bob v2.1.0 model architecture, active session.model & gateway catalog
bob-tuner models
bob-tuner models --from-file model-info.json
BOB_BEARER_TOKEN="<token>" bob-tuner models --live

# Optional: pin an entitled model_name from /inference/v1/model/info (reversible in 1 command)
bob-tuner set-model <model_name_from_model_info>
bob-tuner set-model default   # removes session.model -> stock default (premium-ide)

# Create manual SHA-256 backup
bob-tuner backup

# Validate agents (Bob TFi parser), skills, YAML/JSON & MCP stdio E2E
bob-tuner validate
node scripts/bob-sync.mjs validate
node scripts/bob-sync.mjs dlp-audit
```

---

## Included Specialist Pack (23 Agents & 47 Skills)

- **7 Curated Picker Modes:** `pe-orquestrador`, `pe-arquitetura`, `pe-reverse-engineer`, `pe-seguranca`, `pe-tester`, `pe-sre`, `pe-documentacao`.
- **23 Native `.bob/agents/*.md` Specialists (`model: premium`):** Orchestrator, Architecture, Modernization, Backend Router + Rust / Java / Go / Python / Node.js / .NET specialists, Frontend (React/Next.js + IBM Carbon v11), Blazor WASM, ASP.NET Core MVC, React Native, Database (PostgreSQL), SRE, SRE Investigator, Security (OWASP/CVE), Tester, Documentation, Brain (Context Bank), Research, and Reverse Engineer (REA).
- **47 Technical Skills:** Clean Architecture, Event-Driven Architecture, Build-to-Manage, FinOps SRE, K8s Policy/Troubleshoot, Terraform, Ansible, AWS/Azure/GCP CLI, GitHub Actions, CI/CD, OWASP Review, Security Lib Scan, Reverse Engineer Anything (REA), Spec/Story/Elicitation, Verification Harness, IBM Carbon v11 Tokens & Visual QA, Accessibility (WCAG 2.1 AA), and React/Rust/K8s scaffolds.

---

## Rollback

Every `sync` and `set-model` call creates a timestamped SHA-256 verified snapshot under:
- Windows: `%USERPROFILE%\.bob\settings\backups\<YYYYMMDD_HHMMSS>\`
- macOS/Linux: `~/.bob/settings/backups/<YYYYMMDD_HHMMSS>/`

To restore previous settings, copy `settings.json`, `custom_modes.yaml`, and `mcp.json` from any backup folder back into `~/.bob/settings/` and reload IBM Bob.

## Security & Compliance Note

This repository **never** patches `IBM Bob.exe`, `dist/extension.js`, or enterprise MDM/Registry policies. Every modification uses strictly documented, native IBM Bob user configuration files (`~/.bob/settings/`, `~/.bob/rules/`, `~/.bob/skills/`, `<workspace>/.bob/agents/`).
