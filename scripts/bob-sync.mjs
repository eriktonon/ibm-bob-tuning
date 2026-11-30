#!/usr/bin/env node
/**
 * Zero-Dependencies Fallback Installer, Validator & DLP Gate for IBM Bob v2.1.0+
 * Exact feature parity with the native Rust `bob-tuner` CLI so installation succeeds
 * even on locked corporate machines without Rust/Cargo or npm registry access.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOME = os.homedir();
const CLI_VERSION = "1.0.0";

function isRepoRoot(dir) {
  return (
    Boolean(dir) &&
    fs.existsSync(path.join(dir, "agents")) &&
    fs.existsSync(path.join(dir, "config", "turbo-policy.json"))
  );
}

function resolveRepoRoot(explicitRepo) {
  if (explicitRepo) {
    return path.resolve(explicitRepo);
  }
  const envRepo = (process.env.BOB_TUNING_REPO || "").trim();
  if (envRepo && isRepoRoot(envRepo)) {
    return path.resolve(envRepo);
  }
  const scriptParent = path.resolve(__dirname, "..");
  if (isRepoRoot(scriptParent)) {
    return scriptParent;
  }
  const markerPath = path.join(HOME, ".bob", "settings", ".repo-root");
  if (fs.existsSync(markerPath)) {
    const saved = fs.readFileSync(markerPath, "utf8").trim();
    if (saved && isRepoRoot(saved)) {
      return path.resolve(saved);
    }
  }
  return scriptParent;
}

let REPO_ROOT = resolveRepoRoot();
const VALID_GROUPS = new Set([
  "read", "edit", "execute", "mcp", "skill", "todo", "artifact", "subagent", "mode",
]);
const MODEL_TIERS = new Set(["fast", "premium", "ultra", "explorer"]);

function loadPolicy() {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "config", "turbo-policy.json"), "utf8"));
}

function sanitizeAscii(input) {
  const map = {
    "\u2018": "'", "\u2019": "'", "\u201C": '"', "\u201D": '"',
    "\u2013": "-", "\u2014": "-", "\u00A0": " ", "\u2026": "...", "\u2192": "->",
    "á": "a", "à": "a", "â": "a", "ã": "a", "ä": "a",
    "Á": "A", "À": "A", "Â": "A", "Ã": "A", "Ä": "A",
    "é": "e", "è": "e", "ê": "e", "ë": "e", "É": "E", "È": "E", "Ê": "E", "Ë": "E",
    "í": "i", "ì": "i", "î": "i", "ï": "i", "Í": "I", "Ì": "I", "Î": "I", "Ï": "I",
    "ó": "o", "ò": "o", "ô": "o", "õ": "o", "ö": "o",
    "Ó": "O", "Ò": "O", "Ô": "O", "Õ": "O", "Ö": "O",
    "ú": "u", "ù": "u", "û": "u", "ü": "u", "Ú": "U", "Ù": "U", "Û": "U", "Ü": "U",
    "ç": "c", "Ç": "C", "ñ": "n", "Ñ": "N",
  };
  let out = "";
  for (const ch of String(input || "")) {
    if (ch in map) out += map[ch];
    else if (ch.charCodeAt(0) < 128) out += ch;
  }
  return out;
}

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function writeAtomic(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, content, "utf8");
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.copyFileSync(tmp, filePath);
    fs.rmSync(tmp, { force: true });
  }
}

function backupSettings() {
  const settingsDir = path.join(HOME, ".bob", "settings");
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "_");
  const bakDir = path.join(settingsDir, "backups", stamp);
  fs.mkdirSync(bakDir, { recursive: true });
  const hashes = {};
  for (const fname of ["settings.json", "custom_modes.yaml", "mcp.json"]) {
    const src = path.join(settingsDir, fname);
    if (fs.existsSync(src)) {
      const data = fs.readFileSync(src);
      hashes[fname] = sha256(data);
      fs.writeFileSync(path.join(bakDir, fname), data);
    }
  }
  writeAtomic(
    path.join(bakDir, "manifest.sha256.json"),
    JSON.stringify({ created_at_utc: new Date().toISOString(), source_dir: settingsDir, sha256: hashes }, null, 2) + "\n"
  );
  return bakDir;
}

/** Exact replica of IBM Bob v2.1.0 `TFi`/`IFi`/`CFi` frontmatter parser */
function parseBobAgent(content, filename) {
  const normalized = content.replace(/\r\n/g, "\n");
  const m = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return null;
  const fm = {};
  let currentKey = "";
  for (const line of m[1].split("\n")) {
    const item = line.match(/^\s+-\s+(.+)/);
    if (item && currentKey) {
      if (Array.isArray(fm[currentKey])) fm[currentKey].push(item[1].trim());
      else fm[currentKey] = [item[1].trim()];
      continue;
    }
    const kv = line.match(/^(\w+):\s*(.*)/);
    if (!kv) continue;
    currentKey = kv[1];
    const val = kv[2].trim();
    if (val === "true") fm[currentKey] = true;
    else if (val === "false") fm[currentKey] = false;
    else if (val !== "") fm[currentKey] = val;
  }
  const body = m[2].trim();
  const id = typeof fm.name === "string" ? fm.name : filename.replace(/\.md$/, "");
  return {
    id,
    description: typeof fm.description === "string" ? fm.description : id,
    model: typeof fm.model === "string" && MODEL_TIERS.has(fm.model) ? fm.model : null,
    maxTurns: Number(fm.maxTurns) || 50,
    allowForkContext: fm.allowForkContext !== false,
    groups: Array.isArray(fm.groups) ? fm.groups : null,
    hasOutputConstraints: body.includes("## Output Constraints"),
    body,
    raw: normalized,
  };
}

function deriveSlug(fileStem) {
  const base = fileStem.replace(/^pe-agents-ibm-/, "");
  const short =
    base === "aspnetcore-mvc-frontend"
      ? "mvc-frontend"
      : base === "blazor-wasm-frontend"
        ? "blazor-frontend"
        : base === "react-native-architect"
          ? "react-native"
          : base;
  return `pe-${short}`.toLowerCase().replace(/[^a-z0-9-]/g, "-");
}

function formatDisplayName(slug) {
  const map = {
    sre: "SRE", mvc: "MVC", dotnet: ".NET", nodejs: "Node.js",
    blazor: "Blazor WASM", reverse: "Reverse", engineer: "Engineer (REA)",
  };
  const parts = slug.replace(/^pe-/, "").split("-").map((w) => map[w] || (w[0].toUpperCase() + w.slice(1)));
  return `PE-AGENTS-IBM ${parts.join(" ")}`;
}

function yamlStr(str) {
  return JSON.stringify(sanitizeAscii(str));
}

function summarizeRole(agent, slug) {
  const clean = sanitizeAscii(agent.body);
  const paras = [];
  for (const blk of clean.split(/\n\n+/)) {
    const t = blk.trim();
    if (!t || t.startsWith("#") || t.startsWith("```") || t.startsWith("|") || t.startsWith("---")) continue;
    const one = t.replace(/\s+/g, " ");
    if (one.length >= 30) paras.push(one);
    if (paras.length >= 2) break;
  }
  const base = (paras.length ? paras.join(" ") : sanitizeAscii(agent.description)).slice(0, 1200);
  if (slug === "pe-orquestrador") {
    return `${base} Operational rules in IBM Bob: (1) Delegate specialized work in parallel via spawn_subagent to compiled specialists in .bob/agents/pe-agents-ibm-*.md (all pinned to model: premium - never use generic explore/explorer for architecture, security, or complex coding); (2) Use MCP pe-agents-ibm (list_agents/get_agent/list_skills/get_skill) and rea MCP for reverse engineering; (3) Apply Option A vs Option B analysis and deterministic verification before finishing.`;
  }
  return `${base} Consult your full specialist specification via MCP pe-agents-ibm (get_agent '${agent.id}') when needed and run deterministic verification before completing.`;
}

function buildCustomModesYaml(agents, policy, allModes) {
  let ordered;
  if (allModes) {
    ordered = [...agents].sort((a, b) => {
      const ia = policy.curated_mode_slugs.indexOf(a.slug);
      const ib = policy.curated_mode_slugs.indexOf(b.slug);
      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
    });
  } else {
    ordered = policy.curated_mode_slugs
      .map((s) => agents.find((a) => a.slug === s))
      .filter(Boolean);
  }

  const lines = ["customModes:"];
  for (const a of ordered) {
    let groups = [...(a.groups || ["read", "edit", "execute", "mcp", "skill", "todo"])];
    if (a.slug === "pe-orquestrador") {
      for (const g of ["read", "edit", "execute", "mcp", "skill", "todo", "artifact", "subagent", "mode"]) {
        if (!groups.includes(g)) groups.push(g);
      }
    }
    const when = sanitizeAscii(a.description).slice(0, 320);
    const customInstr =
      a.slug === "pe-orquestrador"
        ? "Orchestrate in waves (Wave 0 architecture/contract -> Wave 1 parallel implementation -> Wave 2 SRE/Security/Tester). Always prefer spawn_subagent with pe-agents-ibm-* specialists (model: premium) instead of the explore (model: explorer) preset. Run deterministic verification before reporting done."
        : "Apply Anti-Sycophancy, compare Option A vs Option B on structural choices, run deterministic verification, and finish with the [RESULTADO] block.";

    lines.push(`  - slug: ${a.slug}`);
    lines.push(`    name: ${yamlStr(formatDisplayName(a.slug))}`);
    lines.push(`    roleDefinition: ${yamlStr(summarizeRole(a, a.slug))}`);
    lines.push(`    whenToUse: ${yamlStr(when)}`);
    lines.push(`    description: ${yamlStr(when.slice(0, 160))}`);
    lines.push(`    customInstructions: ${yamlStr(customInstr)}`);
    lines.push("    groups:");
    for (const g of groups) lines.push(`      - ${g}`);
  }
  return { yaml: lines.join("\n") + "\n", count: ordered.length };
}

function findInPath(candidates) {
  const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const c of candidates) {
      const full = path.join(dir, c);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return path.resolve(full);
    }
  }
  return null;
}

function findReaScript(nodeBin) {
  const cands = [];
  if (nodeBin) {
    const d = path.dirname(nodeBin);
    cands.push(path.join(d, "node_modules", "rea-agents", "scripts", "rea.mjs"));
    cands.push(path.join(d, "..", "lib", "node_modules", "rea-agents", "scripts", "rea.mjs"));
  }
  cands.push(path.join(HOME, "AppData", "Roaming", "npm", "node_modules", "rea-agents", "scripts", "rea.mjs"));
  cands.push("/usr/local/lib/node_modules/rea-agents/scripts/rea.mjs");
  cands.push("/opt/homebrew/lib/node_modules/rea-agents/scripts/rea.mjs");
  return cands.find((p) => fs.existsSync(p)) || null;
}

function isBrokenNpmFetch(entry) {
  return (
    entry &&
    Array.isArray(entry.args) &&
    entry.args.some((a) => typeof a === "string" && a.includes("@modelcontextprotocol/server-fetch"))
  );
}

function buildMcpJson(existingMcp) {
  const isWin = process.platform === "win32";
  const servers = {};

  if (existingMcp && existingMcp.mcpServers && typeof existingMcp.mcpServers === "object") {
    for (const [k, v] of Object.entries(existingMcp.mcpServers)) {
      if (k === "fetch" && isBrokenNpmFetch(v)) continue;
      servers[k] = v;
    }
  }

  // Prefer compiled Rust binary if present; otherwise use zero-deps Node MCP server
  const binName = isWin ? "bob-tuner.exe" : "bob-tuner";
  const repoRustBin = path.join(REPO_ROOT, "target", "release", binName);
  const cargoRustBin = path.join(HOME, ".cargo", "bin", binName);
  const rustBin = fs.existsSync(cargoRustBin)
    ? cargoRustBin
    : fs.existsSync(repoRustBin)
      ? repoRustBin
      : null;

  if (rustBin) {
    servers["pe-agents-ibm"] = {
      command: rustBin,
      args: ["mcp", "--repo", REPO_ROOT],
      timeout: 60000,
      alwaysAllow: ["list_agents", "get_agent", "list_skills", "get_skill", "get_tuning_policy", "search_knowledge", "list_models"],
    };
  } else {
    servers["pe-agents-ibm"] = {
      command: process.execPath,
      args: [path.join(REPO_ROOT, "scripts", "pe-agents-ibm-mcp.mjs"), "--repo", REPO_ROOT],
      timeout: 60000,
      alwaysAllow: ["list_agents", "get_agent", "list_skills", "get_skill", "get_tuning_policy", "search_knowledge", "list_models"],
    };
  }

  const nodeBin = findInPath(isWin ? ["node.exe"] : ["node"]) || process.execPath;
  const npxBin = findInPath(isWin ? ["npx.cmd", "npx.exe"] : ["npx"]);
  const goBin = findInPath(isWin ? ["go.exe"] : ["go"]);
  const reaScript = findReaScript(nodeBin);

  if (reaScript) {
    servers.rea = {
      command: nodeBin,
      args: [reaScript, "mcp"],
      timeout: 120000,
      alwaysAllow: [
        "analyze_javascript_application", "inspect_analysis_view", "inspect_electron_fuses",
        "inspect_artifact", "inspect_pe_resources", "inspect_pe_imports", "inspect_pe_certificates",
        "inspect_native_exports", "inspect_go_binary", "inspect_rust_binary", "inspect_wasm_artifact",
        "inspect_binary_layout", "inspect_sqlite_database", "open_binary", "close_binary",
        "binary_session", "binary_overview", "list_procedures", "search_procedures",
        "list_strings", "search_strings", "analyze_function", "procedure_pseudo_code",
        "trace_application_feature", "get_evidence_bundle", "list_unknowns",
      ],
    };
  }
  if (npxBin) {
    servers["chrome-devtools"] = {
      command: npxBin,
      args: ["-y", "chrome-devtools-mcp@latest"],
      timeout: 60000,
      alwaysAllow: [
        "list_pages", "take_snapshot", "take_screenshot", "list_console_messages",
        "get_console_message", "list_network_requests", "get_network_request",
        "get_css_styles", "lighthouse_audit",
      ],
    };
  }
  if (goBin) {
    servers.gopls = {
      command: goBin,
      args: ["run", "golang.org/x/tools/gopls@latest", "mcp"],
      timeout: 60000,
      alwaysAllow: [
        "go_diagnostics", "go_file_context", "go_package_api",
        "go_search", "go_symbol_references", "go_workspace",
      ],
    };
  }
  return { mcpServers: servers };
}

function loadAgents() {
  const dir = path.join(REPO_ROOT, "agents");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  return files.map((f) => {
    const p = path.join(dir, f);
    const parsed = parseBobAgent(fs.readFileSync(p, "utf8"), f);
    if (!parsed) throw new Error(`Failed parsing agent frontmatter: ${p}`);
    parsed.slug = deriveSlug(parsed.id);
    parsed.filePath = p;
    return parsed;
  });
}

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

function syncCommand(opts) {
  const policy = loadPolicy();
  const agents = loadAgents();
  const settingsDir = path.join(HOME, ".bob", "settings");
  const settingsPath = path.join(settingsDir, "settings.json");
  const modesPath = path.join(settingsDir, "custom_modes.yaml");
  const mcpPath = path.join(settingsDir, "mcp.json");
  const ruleSrc = path.join(REPO_ROOT, "rules", "00-pe-agents-global.md");
  const ruleDst = path.join(HOME, ".bob", "rules", "00-pe-agents-global.md");

  const bakDir = opts.dryRun ? null : backupSettings();

  let existing = {};
  if (fs.existsSync(settingsPath)) {
    existing = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
  }
  existing.session = { ...(existing.session || {}), ...policy.session, defaultMode: policy.default_mode };
  if (opts.model !== undefined) {
    const m = opts.model.trim();
    const norm = !m || m.toLowerCase() === "default" || m.toLowerCase() === "premium-ide" ? "" : m;
    if (!norm) delete existing.session.model;
    else existing.session.model = norm;
  } else {
    const cur = typeof existing.session.model === "string" ? existing.session.model.trim() : "";
    if (!cur || cur.toLowerCase() === "default" || cur.toLowerCase() === "premium-ide") {
      delete existing.session.model;
    }
  }
  existing.chat = { ...(existing.chat || {}), ...policy.chat };
  if (!opts.noTurbo) {
    existing.approval = {
      ...(existing.approval || {}),
      ...policy.approval,
      allowedExecutors: [
        {
          toolId: "execute_command",
          approvedCommands: policy.approved_commands,
          deniedCommands: policy.denied_commands,
        },
      ],
    };
  }
  existing.isCommandSecurityEnabled = policy.isCommandSecurityEnabled;

  const { yaml, count: modesCount } = buildCustomModesYaml(agents, policy, opts.allModes);
  const existingMcp = fs.existsSync(mcpPath) ? JSON.parse(fs.readFileSync(mcpPath, "utf8")) : {};
  const mcpObj = buildMcpJson(existingMcp);
  const mcpText = JSON.stringify(mcpObj, null, 2) + "\n";
  if (mcpText.includes("${")) throw new Error("mcp.json must not contain ${VAR} templates");

  let skillsSynced = 0;
  const srcSkills = path.join(REPO_ROOT, "skills");
  const dstSkills = path.join(HOME, ".bob", "skills");
  if (fs.existsSync(srcSkills)) {
    for (const d of fs.readdirSync(srcSkills, { withFileTypes: true })) {
      if (!d.isDirectory() || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(d.name)) continue;
      if (!fs.existsSync(path.join(srcSkills, d.name, "SKILL.md"))) continue;
      skillsSynced++;
      if (!opts.dryRun) copyDirRecursive(path.join(srcSkills, d.name), path.join(dstSkills, d.name));
    }
  }

  if (!opts.dryRun) {
    writeAtomic(settingsPath, JSON.stringify(existing, null, 2) + "\n");
    writeAtomic(modesPath, yaml);
    if (fs.existsSync(ruleSrc)) writeAtomic(ruleDst, fs.readFileSync(ruleSrc, "utf8"));
    writeAtomic(mcpPath, mcpText);
    writeAtomic(path.join(settingsDir, ".repo-root"), REPO_ROOT + "\n");
  }

  const wsSummary = [];
  for (const ws of opts.workspaces) {
    const absWs = path.resolve(ws);
    if (!fs.existsSync(absWs)) continue;
    let legacy = 0;
    if (!opts.dryRun) {
      const target = path.join(absWs, ".bob", "agents");
      fs.mkdirSync(target, { recursive: true });
      const legacyFiles = fs.readdirSync(target).filter((f) => f.endsWith(".agent.md"));
      if (legacyFiles.length) {
        const bak = path.join(absWs, ".bob", "agents-legacy-backup");
        fs.mkdirSync(bak, { recursive: true });
        for (const lf of legacyFiles) {
          fs.copyFileSync(path.join(target, lf), path.join(bak, lf));
          fs.rmSync(path.join(target, lf), { force: true });
          legacy++;
        }
      }
      for (const a of agents) {
        writeAtomic(path.join(target, `${a.id}.md`), a.raw);
      }
    }
    wsSummary.push({ ws: absWs, count: agents.length, legacy });
  }

  console.log("================================================================================");
  console.log(`IBM BOB v2.1.0 — PE-AGENTS-IBM SYNC (Node Zero-Deps) [${opts.dryRun ? "DRY-RUN" : "APPLIED"}]`);
  console.log("================================================================================");
  if (bakDir) console.log(`  Backup SHA-256:    ${bakDir}`);
  console.log(`  Turbo Mode:        ${opts.noTurbo ? "DISABLED" : "ENABLED"} (${policy.approved_commands.length} allow / ${policy.denied_commands.length} deny)`);
  console.log(`  session.model:     ${existing.session.model || "(omitted -> stock default: premium-ide; subagents: model: premium)"}`);
  console.log(`  Modes in Picker:   ${modesCount} -> ${modesPath}`);
  console.log(`  Global Rules:      ${ruleDst}`);
  console.log(`  Global Skills:     ${skillsSynced} synced to ~/.bob/skills/`);
  console.log(`  Global MCPs (${Object.keys(mcpObj.mcpServers).length}):   [${Object.keys(mcpObj.mcpServers).join(", ")}] -> ${mcpPath}`);
  for (const item of wsSummary) {
    console.log(`  Workspace Agents:  ${item.count} compiled in ${path.join(item.ws, ".bob", "agents")} (legacy archived: ${item.legacy})`);
  }
  console.log("================================================================================");
}

function validateCommand() {
  const policy = loadPolicy();
  const agents = loadAgents();
  if (!agents.length) throw new Error("No agents found");

  for (const a of agents) {
    if (a.id.includes('"') || a.id.includes(" ")) throw new Error(`Invalid agent ID: ${a.id}`);
    if (a.model !== "premium") throw new Error(`Agent ${a.id} model must be 'premium', got '${a.model}'`);
    if (!Array.isArray(a.groups) || !a.groups.includes("read")) throw new Error(`Agent ${a.id} missing valid groups block-list`);
    for (const g of a.groups) {
      if (!VALID_GROUPS.has(g)) throw new Error(`Agent ${a.id} has invalid Bob group '${g}'`);
    }
    if (!a.hasOutputConstraints) throw new Error(`Agent ${a.id} missing ## Output Constraints`);
  }

  const { yaml, count } = buildCustomModesYaml(agents, policy, false);
  if (/[^\x00-\x7F]/.test(yaml)) throw new Error("custom_modes.yaml must be pure ASCII");

  const skillsDir = path.join(REPO_ROOT, "skills");
  let skillsOk = 0;
  for (const d of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(d.name) || d.name.length > 64) {
      throw new Error(`Invalid Bob skill name: ${d.name}`);
    }
    if (!fs.existsSync(path.join(skillsDir, d.name, "SKILL.md"))) {
      throw new Error(`Missing SKILL.md in skills/${d.name}`);
    }
    skillsOk++;
  }

  // Live E2E test of Node MCP server
  const payload = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_agents", arguments: {} } }),
    JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "get_agent", arguments: { name: "../../Cargo.toml" } } }),
  ].join("\n") + "\n";

  const r = spawnSync(process.execPath, [path.join(REPO_ROOT, "scripts", "pe-agents-ibm-mcp.mjs"), "--repo", REPO_ROOT], {
    input: payload,
    encoding: "utf8",
    timeout: 10000,
  });
  if (r.status !== 0) throw new Error(`MCP E2E failed: ${r.stderr}`);
  const replies = r.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l));
  if (replies.length !== 4 || !replies[3].result.isError) {
    throw new Error("MCP E2E path-traversal guard did not reject ../../Cargo.toml");
  }

  console.log(`[PASS] validate: ${agents.length} agents (TFi OK), ${count} curated modes (ASCII OK), ${skillsOk} skills (Bob regex OK), Node MCP E2E OK`);
}

function dlpAuditCommand() {
  const forbidden = [
    { name: "Private LAN IP (192.168.x.x)", rx: /\b192\.168\.\d{1,3}\.\d{1,3}\b/g },
    { name: "Personal Windows path", rx: /C:\\Users\\erikt/gi },
    { name: "Client name (Bradesco/BraDS/HCOM)", rx: /\b(bradesco|brads|hcom|static\.bradesco|dojo@biz)\b/gi },
    { name: "Client bank (BTG/Santander/Gazin)", rx: /\b(btg\s+pactual|santander|gazin)\b/gi },
    { name: "Homelab internal tooling", rx: /\b(opnsense|pfsense|proxmox|tonon-vault|oniontalk|losgallos|jarvis-hud|homelab\.exe|homelab_knowledge|pentest-strix)\b/gi },
    { name: "Other AI IDEs/Agents", rx: /\b(antigravity|claude\s+code|cursor\s+ai|kilo-?code|github\s+copilot|\.cursorrules|\.clauderc)\b/gi },
    { name: "Secret token pattern", rx: /\b(ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9]{24,})\b/g },
  ];

  const violations = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if ([".git", "target", "node_modules"].includes(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        // Skip this script's own regex definitions
        if (path.resolve(full) === path.resolve(fileURLToPath(import.meta.url))) continue;
        const txt = fs.readFileSync(full, "utf8");
        const lines = txt.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          for (const rule of forbidden) {
            rule.rx.lastIndex = 0;
            const m = rule.rx.exec(lines[i]);
            if (m) {
              violations.push(`${path.relative(REPO_ROOT, full)}:${i + 1} [${rule.name}] -> ${m[0]}`);
            }
          }
        }
      }
    }
  }
  walk(REPO_ROOT);

  if (violations.length) {
    console.error(`[FAIL] DLP Audit found ${violations.length} violation(s):`);
    for (const v of violations.slice(0, 50)) console.error("  - " + v);
    process.exit(1);
  }
  console.log("[PASS] DLP Audit: 0 leaks (0 private IPs, 0 client mentions, 0 homelab refs, 0 other-IDE clutter, 0 secrets).");
}

function printHelp() {
  console.log(`bob-tuner ${CLI_VERSION} (zero-dependency Node.js runtime)
Native tuning, PE-AGENTS-IBM agent compiler, safe Turbo Mode & MCP server for IBM Bob v2.1.0+

Usage: bob-tuner [OPTIONS] <COMMAND>

Commands:
  status      Print diagnostic audit of IBM Bob configuration, modes, MCPs, skills, rules, and workspace agents
  backup      Create a SHA-256 verified backup of ~/.bob/settings/
  sync        Apply full IBM Bob tuning (safe Turbo Mode, curated modes, native agents, skills, rules, and MCPs)
  models      Inspect IBM Bob v2.1.0 model architecture, active session.model, or parse/query /inference/v1/model/info
  set-model   Set or reset session.model in ~/.bob/settings/settings.json (e.g. <model_name> or default)
  validate    Validate repository policy, agents (Bob TFi parser parity), skills, and Node MCP E2E
  dlp-audit   Run DLP leak gate across repository assets
  mcp         Run the standalone JSON-RPC 2.0 stdio MCP server (pe-agents-ibm)

Options:
  --repo <PATH>           Path to the ibm-bob-tuning repository root (auto-detected if omitted)
  --workspace <PATH>      Target workspace directory (repeatable; used by sync/status)
  --all-modes             Expose all agents in custom_modes.yaml instead of the 7 curated modes
  --model <ID>            Optional session.model override during sync
  --no-turbo              Skip writing Turbo Mode auto-approval rules into settings.json
  --dry-run               Simulate sync changes without writing files
  --from-file <PATH>      Parse saved JSON from GET /inference/v1/model/info (used by models)
  --live                  Query live IBM Bob gateway with explicit credentials (used by models)
  --token <TOKEN>         Explicit Bearer token or API key for models --live
  --base-url <URL>        IBM Bob gateway base URL for models --live
  --instance-id <ID>      Optional x-instance-id header override for models --live
  --team-id <ID>          Optional x-team-id header override for models --live
  --json                  Output models report as JSON (used by models)
  -h, --help              Print help
  -V, --version           Print version`);
}

function parseModelInfoPayload(rawJson) {
  const val = JSON.parse(rawJson);
  const arr = Array.isArray(val?.data) ? val.data : Array.isArray(val) ? val : null;
  if (!arr) throw new Error("JSON payload does not contain a 'data' array or root array of models");
  const out = [];
  for (const item of arr) {
    const modelName = String(item?.model_name || item?.id || "").trim();
    if (!modelName) continue;
    const info = item?.model_info || {};
    out.push({
      model_name: modelName,
      exposed: typeof info.exposed === "boolean" ? info.exposed : typeof item?.exposed === "boolean" ? item.exposed : true,
      max_input_tokens: Number(info.max_input_tokens || item?.max_input_tokens) || null,
      max_tokens: Number(info.max_tokens || info.max_output_tokens || item?.max_tokens) || null,
      supports_vision: Boolean(info.supports_vision ?? item?.supports_vision ?? false),
      supports_prompt_caching: Boolean(info.supports_prompt_caching ?? item?.supports_prompt_caching ?? false),
    });
  }
  return out;
}

function formatGatewayModelsTable(entries) {
  const lines = [
    "================================================================================",
    `IBM BOB GATEWAY MODELS (/inference/v1/model/info) — ${entries.length} model(s)`,
    "================================================================================",
    `${"MODEL_NAME".padEnd(36)} ${"EXPOSED".padEnd(8)} ${"MAX_INPUT".padEnd(12)} ${"MAX_OUT".padEnd(10)} ${"VISION".padEnd(7)} ${"CACHE".padEnd(7)}`,
    "-".repeat(80),
  ];
  for (const e of entries) {
    lines.push(
      `${e.model_name.padEnd(36)} ${(e.exposed ? "yes" : "no").padEnd(8)} ${String(e.max_input_tokens ?? "-").padEnd(12)} ${String(e.max_tokens ?? "-").padEnd(10)} ${(e.supports_vision ? "yes" : "no").padEnd(7)} ${(e.supports_prompt_caching ? "yes" : "no").padEnd(7)}`
    );
  }
  lines.push("================================================================================");
  lines.push("To pin an entitled model_name: bob-tuner set-model <MODEL_NAME>");
  lines.push("To revert to stock default:    bob-tuner set-model default");
  return lines.join("\n");
}

async function modelsCommand(opts) {
  if (opts.fromFile) {
    const entries = parseModelInfoPayload(fs.readFileSync(opts.fromFile, "utf8"));
    console.log(opts.json ? JSON.stringify(entries, null, 2) : formatGatewayModelsTable(entries));
    return;
  }

  if (opts.live) {
    const bearer = (opts.token || process.env.BOB_BEARER_TOKEN || process.env.BOB_API_KEY || "").trim();
    if (!bearer) {
      if (opts.json) {
        console.log(
          JSON.stringify(
            {
              error: "missing_explicit_credential",
              message:
                "Pass --token <TOKEN> or set BOB_BEARER_TOKEN / BOB_API_KEY, or use --from-file <model-info.json> exported from IBM Bob DevTools Network tab.",
            },
            null,
            2
          )
        );
      } else {
        console.log("[INFO] --live requires an explicit credential (--token, BOB_BEARER_TOKEN, or BOB_API_KEY).");
        console.log("       By design, bob-tuner never scrapes internal IDE tokens from Bob's memory or storage.");
        console.log("       Option A (Zero-Token): Save 'model/info' JSON from IBM Bob DevTools (Network tab) and run:");
        console.log("                              bob-tuner models --from-file model-info.json");
        console.log("       Option B (Live API):   BOB_BEARER_TOKEN=\"<token>\" bob-tuner models --live");
      }
      return;
    }

    const baseUrl = (opts.baseUrl || "https://api.us-east.bob.ibm.com").replace(/\/+$/, "");
    let regionUrl = baseUrl;
    let instanceId = opts.instanceId;
    let teamId = opts.teamId;

    if (!instanceId || !teamId) {
      try {
        const profResp = await fetch(`${baseUrl}/admin/v1/profile`, {
          headers: { Accept: "application/json", Authorization: `Bearer ${bearer}` },
        });
        if (profResp.ok) {
          const p = await profResp.json();
          if (p.regionUrl || p.region_url) regionUrl = String(p.regionUrl || p.region_url).replace(/\/+$/, "");
          if (!instanceId) instanceId = p.instanceId || p.instance_id || p.instance?.id || p.instances?.[0]?.id;
          if (!teamId) teamId = p.teamId || p.team_id || p.team?.id || p.teams?.[0]?.id;
        }
      } catch {
        // Fallback to baseUrl
      }
    }

    const headers = { Accept: "application/json", Authorization: `Bearer ${bearer}` };
    if (instanceId) headers["x-instance-id"] = String(instanceId);
    if (teamId) headers["x-team-id"] = String(teamId);

    const resp = await fetch(`${regionUrl}/inference/v1/model/info`, { headers });
    if (!resp.ok) {
      throw new Error(`GET ${regionUrl}/inference/v1/model/info failed with HTTP ${resp.status}`);
    }
    const raw = await resp.text();
    const entries = parseModelInfoPayload(raw);
    console.log(opts.json ? JSON.stringify(entries, null, 2) : formatGatewayModelsTable(entries));
    return;
  }

  const sp = path.join(HOME, ".bob", "settings", "settings.json");
  const obj = fs.existsSync(sp) ? JSON.parse(fs.readFileSync(sp, "utf8")) : {};
  const defaultMode = obj?.session?.defaultMode || "pe-orquestrador";
  const rawModel = obj?.session?.model ?? null;
  const activeModelLabel = !rawModel ? "(omitted -> stock default: premium-ide)" : rawModel;

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          settingsPath: sp,
          defaultMode,
          sessionModel: rawModel,
          effectiveModelAlias: rawModel || "premium-ide",
          envByok: { PROVIDER: process.env.PROVIDER || null, MODEL: process.env.MODEL || null },
          uiPickerHiddenReason:
            "In IBM Bob v2.1.0 production builds, getVisibleTiers(false) returns only 1 visible tier (Premium), and ModelPicker returns null when tiers.length <= 1.",
          nativeGatewayAliases: [
            {
              id: "premium-ide",
              role: "Default production chat & specialist subagent alias (fast/premium/ultra all collapse to premium-ide in prod)",
            },
            { id: "explorer", role: "Built-in lightweight exploration subagent alias (used by stock explore subagent)" },
          ],
          auxiliaryGatewayModels: [
            { id: "openai/gpt-oss-20b", role: "Default auxiliary utility model (gatewayModels.js)" },
            { id: "granite-8b-code-instruct", role: "Default code completion / auxiliary model (gatewayModels.js)" },
          ],
          discoveryMethods: {
            devToolsNetwork:
              "Inside IBM Bob IDE: Help -> Toggle Developer Tools -> Network -> filter 'model/info' -> Ctrl+Shift+P -> Developer: Reload Window. Save response JSON and run: bob-tuner models --from-file model-info.json",
            liveApi: "BOB_BEARER_TOKEN=<token> bob-tuner models --live",
          },
        },
        null,
        2
      )
    );
    return;
  }

  console.log("================================================================================");
  console.log("IBM BOB v2.1.0 — MODEL ARCHITECTURE & GATEWAY CATALOG");
  console.log("================================================================================");
  console.log(`  settings.json:       ${sp}`);
  console.log(`  session.defaultMode: ${defaultMode}`);
  console.log(`  session.model:       ${activeModelLabel}`);
  console.log("");
  console.log("  [Why the Model Dropdown is Hidden in IBM Bob v2.1.0 UI]");
  console.log("  - In production builds, MODEL_TIERS collapses fast/premium/ultra -> 'premium-ide'.");
  console.log("  - getVisibleTiers(false) returns only 1 tier ('Premium'), and ModelPicker renders");
  console.log("    null whenever visibleTiers.length <= 1 (setDevMode is never called in prod).");
  console.log("");
  console.log("  [Verified Built-in Gateway Aliases & Auxiliary Models]");
  console.log("  - premium-ide              Primary chat & PE-AGENTS-IBM subagent alias (model: premium)");
  console.log("  - explorer                 Lightweight built-in explore subagent alias");
  console.log("  - openai/gpt-oss-20b       Auxiliary utility model (gatewayModels.js)");
  console.log("  - granite-8b-code-instruct Auxiliary code model (gatewayModels.js)");
  console.log("");
  console.log("  [How to List All Direct model_name IDs Entitled for Your Account]");
  console.log("  1. Zero-Token via IBM Bob DevTools (Recommended):");
  console.log("     - Open IBM Bob -> Help -> Toggle Developer Tools -> Network tab");
  console.log("     - Filter by 'model/info' and run Ctrl+Shift+P -> 'Developer: Reload Window'");
  console.log("     - Inspect data[].model_name or save JSON and run:");
  console.log("       bob-tuner models --from-file model-info.json");
  console.log("  2. Live Gateway Query (Explicit User Credential Only):");
  console.log("     - BOB_BEARER_TOKEN=\"<token>\" bob-tuner models --live");
  console.log("");
  console.log("  [How to Switch or Revert session.model Safely]");
  console.log("  - Pin an entitled model: bob-tuner set-model <model_name_from_model_info>");
  console.log("  - Revert to stock alias: bob-tuner set-model default");
  console.log("================================================================================");
}

function statusCommand(opts) {
  const settingsDir = path.join(HOME, ".bob", "settings");
  const sp = path.join(settingsDir, "settings.json");
  const cm = path.join(settingsDir, "custom_modes.yaml");
  const mp = path.join(settingsDir, "mcp.json");
  const rulesDir = path.join(HOME, ".bob", "rules");
  const skillsDir = path.join(HOME, ".bob", "skills");

  console.log("================================================================================");
  console.log("IBM BOB v2.1.0 — CONFIGURATION AUDIT");
  console.log("================================================================================");

  if (fs.existsSync(sp)) {
    const obj = JSON.parse(fs.readFileSync(sp, "utf8"));
    const defaultMode = obj?.session?.defaultMode || "(default: agent)";
    const model = typeof obj?.session?.model === "string" ? obj.session.model.trim() : "";
    const autoApprove = Boolean(obj?.approval?.autoApprovalEnabled);
    const firstExec = Array.isArray(obj?.approval?.allowedExecutors) ? obj.approval.allowedExecutors[0] : null;
    const allowCnt = Array.isArray(firstExec?.approvedCommands) ? firstExec.approvedCommands.length : 0;
    const denyCnt = Array.isArray(firstExec?.deniedCommands) ? firstExec.deniedCommands.length : 0;
    console.log(`  settings.json:     ${sp}`);
    console.log(`    defaultMode:     ${defaultMode}`);
    console.log(`    session.model:   ${model || "(omitted -> stock default: premium-ide)"}`);
    console.log(`    autoApproval:    ${autoApprove ? "ON" : "OFF"} (allow=${allowCnt}, deny=${denyCnt})`);
  } else {
    console.log("  settings.json:     MISSING");
  }

  if (fs.existsSync(cm)) {
    const raw = fs.readFileSync(cm, "utf8");
    const cnt = (raw.match(/^\s*-\s+slug:/gm) || []).length;
    console.log(`  custom_modes.yaml: ${cnt} mode(s)`);
  } else {
    console.log("  custom_modes.yaml: MISSING");
  }

  if (fs.existsSync(mp)) {
    const obj = JSON.parse(fs.readFileSync(mp, "utf8"));
    const names = obj?.mcpServers && typeof obj.mcpServers === "object" ? Object.keys(obj.mcpServers) : [];
    console.log(`  mcp.json:          ${names.length} server(s): [${names.join(", ")}]`);
  } else {
    console.log("  mcp.json:          MISSING");
  }

  const rulesCnt = fs.existsSync(rulesDir)
    ? fs.readdirSync(rulesDir, { withFileTypes: true }).filter((d) => d.isFile()).length
    : 0;
  const skillsCnt = fs.existsSync(skillsDir)
    ? fs
        .readdirSync(skillsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && fs.existsSync(path.join(skillsDir, d.name, "SKILL.md"))).length
    : 0;
  console.log(`  ~/.bob/rules:      ${rulesCnt} file(s)`);
  console.log(`  ~/.bob/skills:     ${skillsCnt} skill(s)`);

  for (const ws of opts.workspaces) {
    const adir = path.join(path.resolve(ws), ".bob", "agents");
    const cnt = fs.existsSync(adir)
      ? fs.readdirSync(adir).filter((f) => f.endsWith(".md") && !f.endsWith(".agent.md")).length
      : 0;
    console.log(`  WS .bob/agents:    ${cnt} agent(s) in ${ws}`);
  }
  console.log("================================================================================");
}

function mcpCommand() {
  const mcpScript = path.join(REPO_ROOT, "scripts", "pe-agents-ibm-mcp.mjs");
  if (!fs.existsSync(mcpScript)) {
    console.error(`[ERROR] MCP script not found: ${mcpScript}`);
    process.exit(1);
  }
  const res = spawnSync(process.execPath, [mcpScript, "--repo", REPO_ROOT], { stdio: "inherit" });
  process.exit(res.status ?? 0);
}

function parseArgs(argv) {
  const tokens = argv.slice(2);
  let cmd = null;
  const opts = {
    repo: undefined,
    workspaces: [],
    allModes: false,
    noTurbo: false,
    dryRun: false,
    model: undefined,
    fromFile: undefined,
    live: false,
    token: undefined,
    baseUrl: undefined,
    instanceId: undefined,
    teamId: undefined,
    json: false,
    help: false,
    version: false,
  };

  function requireValue(flag, i) {
    if (i + 1 >= tokens.length) {
      console.error(`[ERROR] Missing value for ${flag}`);
      process.exit(2);
    }
    return tokens[i + 1];
  }

  for (let i = 0; i < tokens.length; i++) {
    const a = tokens[i];
    if (a === "-h" || a === "--help") {
      opts.help = true;
    } else if (a === "-V" || a === "--version") {
      opts.version = true;
    } else if (a === "--repo") {
      opts.repo = requireValue("--repo", i);
      i++;
    } else if (a.startsWith("--repo=")) {
      opts.repo = a.slice("--repo=".length);
    } else if (a === "--workspace") {
      opts.workspaces.push(requireValue("--workspace", i));
      i++;
    } else if (a.startsWith("--workspace=")) {
      opts.workspaces.push(a.slice("--workspace=".length));
    } else if (a === "--all-modes") {
      opts.allModes = true;
    } else if (a === "--no-turbo") {
      opts.noTurbo = true;
    } else if (a === "--dry-run") {
      opts.dryRun = true;
    } else if (a === "--model") {
      opts.model = requireValue("--model", i);
      i++;
    } else if (a.startsWith("--model=")) {
      opts.model = a.slice("--model=".length);
    } else if (a === "--from-file") {
      opts.fromFile = requireValue("--from-file", i);
      i++;
    } else if (a.startsWith("--from-file=")) {
      opts.fromFile = a.slice("--from-file=".length);
    } else if (a === "--live") {
      opts.live = true;
    } else if (a === "--token") {
      opts.token = requireValue("--token", i);
      i++;
    } else if (a.startsWith("--token=")) {
      opts.token = a.slice("--token=".length);
    } else if (a === "--base-url") {
      opts.baseUrl = requireValue("--base-url", i);
      i++;
    } else if (a.startsWith("--base-url=")) {
      opts.baseUrl = a.slice("--base-url=".length);
    } else if (a === "--instance-id") {
      opts.instanceId = requireValue("--instance-id", i);
      i++;
    } else if (a.startsWith("--instance-id=")) {
      opts.instanceId = a.slice("--instance-id=".length);
    } else if (a === "--team-id") {
      opts.teamId = requireValue("--team-id", i);
      i++;
    } else if (a.startsWith("--team-id=")) {
      opts.teamId = a.slice("--team-id=".length);
    } else if (a === "--json") {
      opts.json = true;
    } else if (!cmd && !a.startsWith("-")) {
      cmd = a;
    } else if (cmd === "set-model" && opts.model === undefined && !a.startsWith("-")) {
      opts.model = a;
    } else {
      console.error(`[ERROR] Unknown argument: ${a}`);
      process.exit(2);
    }
  }

  return { cmd: cmd || "status", opts };
}

const { cmd, opts } = parseArgs(process.argv);
REPO_ROOT = resolveRepoRoot(opts.repo);

if (opts.version) {
  console.log(`bob-tuner ${CLI_VERSION} (node fallback)`);
  process.exit(0);
}
if (opts.help || cmd === "help") {
  printHelp();
  process.exit(0);
}

if (cmd === "sync") syncCommand(opts);
else if (cmd === "validate") validateCommand();
else if (cmd === "dlp-audit") dlpAuditCommand();
else if (cmd === "mcp") mcpCommand();
else if (cmd === "models") await modelsCommand(opts);
else if (cmd === "backup") console.log("[OK] SHA-256 backup saved at:", backupSettings());
else if (cmd === "set-model") {
  if (opts.model === undefined) {
    console.error("[ERROR] Missing required argument <MODEL>. Usage: bob-tuner set-model <model_name|default>");
    process.exit(2);
  }
  const bak = backupSettings();
  const sp = path.join(HOME, ".bob", "settings", "settings.json");
  const obj = fs.existsSync(sp) ? JSON.parse(fs.readFileSync(sp, "utf8")) : {};
  const raw = opts.model.trim();
  const norm = !raw || raw.toLowerCase() === "default" || raw.toLowerCase() === "premium-ide" ? "" : raw;
  const prevSession = obj.session && typeof obj.session === "object" && !Array.isArray(obj.session) ? obj.session : {};
  obj.session = { ...prevSession };
  if (!norm) {
    delete obj.session.model;
  } else {
    obj.session.model = norm;
  }
  writeAtomic(sp, JSON.stringify(obj, null, 2) + "\n");
  if (!norm) {
    console.log(`[OK] session.model removed -> stock default (premium-ide) (backup: ${bak})`);
  } else {
    console.log(`[OK] session.model updated to '${norm}' (backup: ${bak})`);
    if (!["explorer", "fast", "premium", "ultra"].includes(norm)) {
      console.log("[WARN] The IBM Bob LiteLLM gateway only accepts model_name IDs entitled in GET /inference/v1/model/info for your account.");
      console.log(`       If chat returns 'ProviderError: model "${norm}" not found or not accessible', revert immediately with: bob-tuner set-model default`);
    }
  }
} else if (cmd === "status") {
  statusCommand(opts);
} else {
  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(2);
}
