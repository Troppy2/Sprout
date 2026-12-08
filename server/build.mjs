import { build } from "esbuild";
import { rmSync } from "node:fs";

// Bundles src/ into one file Node can run. tsc only type-checks (noEmit).
// The output directory is cleared first so a renamed file cannot linger (BB-017).
rmSync("dist", { recursive: true, force: true });

const common = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  packages: "external",
  sourcemap: true,
};

// dist/index.js: the MCP server (one per client). dist/host.js: the native host Chrome launches (phase 2).
Promise.all([
  build({ ...common, entryPoints: ["src/index.ts"], outfile: "dist/index.js" }),
  build({ ...common, entryPoints: ["src/host/main.ts"], outfile: "dist/host.js" }),
])
  .then(() => console.log("server build ok"))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
