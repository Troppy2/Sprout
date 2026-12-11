// Run by npm before packing or publishing: builds everything the package ships.
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, rmSync } from "node:fs";

const run = (cwd, command) => execFileSync(command, { cwd, stdio: "inherit", shell: true });

run("../extension", "npm install --no-audit --no-fund");
run("../extension", "npm run build");
run(".", "node build.mjs");
rmSync("extension", { recursive: true, force: true });
cpSync("../extension/dist", "extension", { recursive: true });
copyFileSync("../LICENSE", "LICENSE");
