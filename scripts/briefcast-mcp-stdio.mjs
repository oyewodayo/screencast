#!/usr/bin/env node
/**
 * Zero-dependency standard `stdio` MCP bridge for Briefcast Video Editor.
 *
 * Lets Claude Desktop, Cursor, Windsurf, Zed, Codex, and Antigravity connect to a live
 * Briefcast Editor session over standard MCP stdio with ZERO manual token copy-pasting:
 * it automatically discovers `mcp-connection.json` from Briefcast's app data directory
 * (or uses BRIEFCAST_MCP_URL + BRIEFCAST_MCP_TOKEN env overrides).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

function candidateConnectionFiles() {
  const candidates = [];
  if (process.env.BRIEFCAST_MCP_CONNECTION_FILE) {
    candidates.push(process.env.BRIEFCAST_MCP_CONNECTION_FILE);
  }
  const appId = "com.withbriefs.briefcast";
  if (process.platform === "win32" && process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, appId, "mcp-connection.json"));
  } else if (process.platform === "darwin") {
    candidates.push(
      path.join(os.homedir(), "Library", "Application Support", appId, "mcp-connection.json")
    );
  } else {
    const xdg = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
    candidates.push(path.join(xdg, appId, "mcp-connection.json"));
  }
  return candidates;
}

function resolveConnection() {
  if (process.env.BRIEFCAST_MCP_URL && process.env.BRIEFCAST_MCP_TOKEN) {
    return {
      mcpEndpoint: process.env.BRIEFCAST_MCP_URL.replace(/\/$/, ""),
      token: process.env.BRIEFCAST_MCP_TOKEN.trim(),
    };
  }
  for (const file of candidateConnectionFiles()) {
    try {
      if (!fs.existsSync(file)) continue;
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (parsed?.mcpEndpoint && parsed?.token) {
        return { mcpEndpoint: String(parsed.mcpEndpoint), token: String(parsed.token) };
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function writeOut(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

let sessionId = null;

async function handleLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  const conn = resolveConnection();
  if (!conn) {
    if (req.id !== undefined) {
      writeOut({
        jsonrpc: "2.0",
        id: req.id,
        error: {
          code: -32001,
          message:
            "Briefcast MCP server is not running. Open a video in Briefcast Editor → AI & Bus → Start MCP Server.",
        },
      });
    }
    return;
  }

  try {
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${conn.token}`,
    };
    if (sessionId) headers["Mcp-Session-Id"] = sessionId;

    const resp = await fetch(conn.mcpEndpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(req),
    });

    const sid = resp.headers.get("mcp-session-id");
    if (sid) sessionId = sid;

    if (resp.status === 202 || resp.status === 204) return;
    const text = await resp.text();
    if (!text.trim()) return;

    const data = JSON.parse(text);
    writeOut(data);
  } catch (err) {
    if (req.id !== undefined) {
      writeOut({
        jsonrpc: "2.0",
        id: req.id,
        error: {
          code: -32000,
          message: `Could not reach Briefcast MCP server at ${conn.mcpEndpoint}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        },
      });
    }
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  void handleLine(line);
});
