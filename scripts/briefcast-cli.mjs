#!/usr/bin/env node
// scripts/briefcast-cli.mjs
//
// Zero-dependency CLI client for Briefcast's Local Loopback Agent & MCP Server.
// Usage:
//   BRIEFCAST_MCP_TOKEN=<token> node scripts/briefcast-cli.mjs health
//   BRIEFCAST_MCP_TOKEN=<token> node scripts/briefcast-cli.mjs snapshot
//   BRIEFCAST_MCP_TOKEN=<token> node scripts/briefcast-cli.mjs exec '{"type":"overlay.addText","text":"Hello"}'
//   BRIEFCAST_MCP_TOKEN=<token> node scripts/briefcast-cli.mjs batch ./edits.json
//   BRIEFCAST_MCP_TOKEN=<token> node scripts/briefcast-cli.mjs mcp-tools

import fs from "node:fs";

const BASE_URL = (process.env.BRIEFCAST_MCP_URL || "http://127.0.0.1:47821").replace(/\/+$/, "");
const TOKEN = (process.env.BRIEFCAST_MCP_TOKEN || "").trim();

function usage() {
  console.log(`Briefcast Editor CLI (connects to ${BASE_URL})
Commands:
  health                     Check if Briefcast's local MCP server is running
  snapshot                   Print the open project's JSON snapshot (v1)
  exec '<command-json>'      Execute a single EditorCommand live on the open timeline
  batch <path-to-json>       Execute a JSON array of EditorCommands live (auto-snapshot enabled)
  mcp-tools                  List available MCP tools via JSON-RPC 2.0 POST /mcp

Environment:
  BRIEFCAST_MCP_URL          Server URL (default: http://127.0.0.1:47821)
  BRIEFCAST_MCP_TOKEN        Session Bearer token from Briefcast AI & Bus -> Start MCP Server`);
}

function authHeaders() {
  if (!TOKEN) {
    console.error("Error: Set BRIEFCAST_MCP_TOKEN (copy it from Briefcast Editor -> AI & Bus -> Local Agent MCP Bridge).");
    process.exit(1);
  }
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${TOKEN}`,
  };
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  if (!cmd || cmd === "-h" || cmd === "--help") {
    usage();
    process.exit(0);
  }

  if (cmd === "health") {
    const res = await fetch(`${BASE_URL}/health`);
    console.log(JSON.stringify(await res.json(), null, 2));
    return;
  }

  if (cmd === "snapshot") {
    const res = await fetch(`${BASE_URL}/api/snapshot`, { headers: authHeaders() });
    const body = await res.json();
    console.log(JSON.stringify(body, null, 2));
    process.exit(res.ok ? 0 : 1);
  }

  if (cmd === "exec") {
    if (!arg) {
      console.error("Error: pass a JSON EditorCommand string.");
      process.exit(1);
    }
    const command = JSON.parse(arg);
    const res = await fetch(`${BASE_URL}/api/commands`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ command }),
    });
    console.log(JSON.stringify(await res.json(), null, 2));
    process.exit(res.ok ? 0 : 1);
  }

  if (cmd === "batch") {
    if (!arg) {
      console.error("Error: pass a path to a JSON file containing an array of commands or { commands: [...] }.");
      process.exit(1);
    }
    const parsed = JSON.parse(fs.readFileSync(arg, "utf8"));
    const payload = Array.isArray(parsed) ? { commands: parsed, autoSnapshot: true } : parsed;
    const res = await fetch(`${BASE_URL}/api/commands`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify(payload),
    });
    console.log(JSON.stringify(await res.json(), null, 2));
    process.exit(res.ok ? 0 : 1);
  }

  if (cmd === "mcp-tools") {
    const res = await fetch(`${BASE_URL}/mcp`, {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    console.log(JSON.stringify(await res.json(), null, 2));
    process.exit(res.ok ? 0 : 1);
  }

  console.error(`Unknown command: ${cmd}`);
  usage();
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
