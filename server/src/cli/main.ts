#!/usr/bin/env node
/**
 * The `sprout-browser` command.
 *   sprout-browser setup [--yes] [--dry-run]   install and configure
 *   sprout-browser                             run the MCP server
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { applyEntry, detectClients, type Client, type ServerEntry } from "./clients.js";
import { install } from "./install.js";
import { prepareLoadStep } from "./load-step.js";

const HELP = `Usage:
  npx sprout-browser setup            install Sprout and configure your MCP clients
  npx sprout-browser setup --yes      same, without asking
  npx sprout-browser setup --dry-run  show what would change, change nothing
  npx sprout-browser                  run the MCP server`;

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await prompt.question(`${question} [Y/n] `)).trim().toLowerCase();
  prompt.close();
  return answer === "" || answer === "y" || answer === "yes";
}

function configure(client: Client, entry: ServerEntry): void {
  const existed = existsSync(client.file);
  const before = existed ? readFileSync(client.file, "utf8") : "";
  const after = applyEntry(client.id, before, entry);
  if (after === null) {
    console.log(`${client.name}: left ${client.file} alone (it has comments or an unexpected shape).`);
    console.log(`  Add a "sprout" server by hand: command ${entry.command}, args ${JSON.stringify(entry.args)}`);
    return;
  }
  if (after === before) {
    console.log(`${client.name}: already set up.`);
    return;
  }
  const backup = `${client.file}.bak-sprout`;
  if (existed && !existsSync(backup)) copyFileSync(client.file, backup);
  mkdirSync(path.dirname(client.file), { recursive: true });
  writeFileSync(client.file, after);
  console.log(`${client.name}: updated ${client.file}${existed ? ` (backup: ${backup})` : ""}`);
}

async function setup(flags: Set<string>): Promise<void> {
  const where = { platform: process.platform, home: os.homedir(), env: process.env };
  const clients = detectClients(where);
  const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

  console.log("Sprout will be installed in ~/.sprout and registered as a Chrome native host.");
  console.log(clients.length ? "MCP clients found:" : "No MCP clients found.");
  for (const client of clients) console.log(`  - ${client.name}: ${client.file}`);
  if (flags.has("--dry-run")) return;

  const configureThem = clients.length > 0 && (flags.has("--yes") || (await confirm("Add Sprout to these?")));

  const installed = install({
    ...where,
    packageRoot,
    node: process.execPath,
    run: (command, args) => void execFileSync(command, args, { stdio: "ignore" }),
    log: (message) => console.log(message),
  });
  const entry = { command: process.execPath, args: [installed.server] };

  if (configureThem) {
    for (const client of clients) configure(client, entry);
  } else {
    console.log(`No client config changed. Server command: ${entry.command} ${JSON.stringify(installed.server)}`);
  }

  const step = prepareLoadStep({
    platform: where.platform,
    extension: installed.extension,
    // A path is only given to the clipboard on stdin, never to a shell.
    run: (command, args, input) =>
      void execFileSync(command, args, { input, stdio: [input === undefined ? "ignore" : "pipe", "ignore", "ignore"], timeout: 5000 }),
  });

  console.log(`
Last steps (Chrome does not let a script do these):
  1. Open chrome://extensions${step.opened ? " (if it did not just open)" : ""} and turn on Developer mode
  2. Click "Load unpacked" and choose ${installed.extension}${step.copied ? " (path copied to your clipboard)" : ""}
  3. Restart your MCP client`);
}

const [command, ...rest] = process.argv.slice(2);
if (command === "setup") {
  await setup(new Set(rest));
} else if (command === undefined) {
  // Built next to this file. A URL keeps the bundler from inlining the server.
  await import(new URL("./index.js", import.meta.url).href);
} else {
  console.error(HELP);
  process.exit(command === "--help" || command === "-h" ? 0 : 1);
}
