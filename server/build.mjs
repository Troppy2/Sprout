import { build } from "esbuild";
import { rmSync } from "node:fs";

// Bundles src/ into files Node can run. tsc only type-checks (noEmit).
// The output directory is cleared first so a renamed file cannot linger (BB-017).
rmSync("dist", { recursive: true, force: true });

// Dependencies are bundled in, so setup can copy index.js and host.js into
// ~/.sprout and run them with no node_modules. Some of them are CommonJS and
// call require, which an ES module does not have on its own.
const common = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module";\nconst require = __createRequire(import.meta.url);',
  },
  sourcemap: true,
};

// dist/index.js: the MCP server (one per client). dist/host.js: the native host
// Chrome launches. dist/cli.js: the sprout-browser command.
Promise.all([
  build({ ...common, entryPoints: ["src/index.ts"], outfile: "dist/index.js" }),
  build({ ...common, entryPoints: ["src/host/main.ts"], outfile: "dist/host.js" }),
  build({ ...common, entryPoints: ["src/cli/main.ts"], outfile: "dist/cli.js" }),
])
  .then(() => console.log("server build ok"))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
