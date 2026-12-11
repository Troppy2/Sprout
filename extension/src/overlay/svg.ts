/**
 * Icons for injected UI. Pages with Trusted Types (Gmail) block innerHTML, even
 * from the isolated world, so the markup is parsed here and built element by
 * element on the page (BB-083). Only for Sprout's own static icons: elements
 * and double-quoted attributes, no text content.
 */
export interface SvgNode {
  tag: string;
  attrs: Record<string, string>;
  children: SvgNode[];
}

export function parseSvg(markup: string): SvgNode {
  const root: SvgNode = { tag: "", attrs: {}, children: [] };
  const stack = [root];
  for (const [, close, tag, rawAttrs, selfClose] of markup.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<(\/?)([a-zA-Z]+)([^<>]*?)(\/?)>/g)) {
    if (close) {
      stack.pop();
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const [, name, value] of rawAttrs.matchAll(/([\w:-]+)="([^"]*)"/g)) if (name !== "xmlns") attrs[name] = value;
    const node: SvgNode = { tag, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!selfClose) stack.push(node);
  }
  return root.children[0];
}

/** Injected-script source: `svg(node)` returns the live element. */
export const BUILD_SVG = `function svg(n) {
  var e = document.createElementNS("http://www.w3.org/2000/svg", n.tag);
  for (var k in n.attrs) e.setAttribute(k, n.attrs[k]);
  for (var i = 0; i < n.children.length; i++) e.appendChild(svg(n.children[i]));
  return e;
}`;
