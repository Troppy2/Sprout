import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

// esbuild plugin for text imports used by injected UI (phase 4.14 toast, phase 5 overlay):
// - `./x.css?inline` loads the CSS as a string, with styles/tokens.css prepended and its
//   :root rewritten to :host, so the closed shadow root gets the color variables.
// - `./x.svg?raw` loads the file as a string.
// Vitest (Vite) understands both suffixes natively; this plugin gives esbuild the same.

export function hostTokens(tokens, css) {
  return `${tokens.replace(/:root\b/g, ":host")}\n${css}`;
}

export function textLoader({ tokensPath }) {
  return {
    name: "sprout-text-loader",
    setup(b) {
      b.onResolve({ filter: /\?(inline|raw)$/ }, (args) => {
        const [file, kind] = args.path.split("?");
        return { path: resolve(dirname(args.importer), file), namespace: `sprout-${kind}` };
      });
      b.onLoad({ filter: /.*/, namespace: "sprout-inline" }, (args) => ({
        contents: hostTokens(readFileSync(tokensPath, "utf8"), readFileSync(args.path, "utf8")),
        loader: "text",
      }));
      b.onLoad({ filter: /.*/, namespace: "sprout-raw" }, (args) => ({
        contents: readFileSync(args.path, "utf8"),
        loader: "text",
      }));
    },
  };
}
