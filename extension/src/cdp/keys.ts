/**
 * Key combos for `computer {action: "key"}`: "Enter", "Tab", "ctrl+a",
 * "shift+Tab", or a space separated sequence ("ctrl+a Delete"). Pure, so the
 * parsing is unit tested without Chrome (tests/unit/keys.test.ts).
 *
 * CDP modifier bits: Alt=1, Ctrl=2, Meta=4, Shift=8.
 * Key values: https://developer.mozilla.org/en-US/docs/Web/API/UI_Events/Keyboard_event_key_values
 */

export interface KeyPress {
  /** KeyboardEvent.key, e.g. "Enter", "a", "A". */
  key: string;
  /** KeyboardEvent.code, e.g. "Enter", "KeyA". */
  code: string;
  /** Windows virtual key code, e.g. 13 for Enter. */
  keyCode: number;
  modifiers: number;
  /** The character this press types, if any (no text while ctrl/alt/meta is held). */
  text?: string;
}

const MODIFIERS: Record<string, number> = {
  alt: 1,
  option: 1,
  ctrl: 2,
  control: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  shift: 8,
};

/** Named keys, matched case-insensitively. */
const NAMED: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  return: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", keyCode: 9 },
  escape: { key: "Escape", code: "Escape", keyCode: 27 },
  esc: { key: "Escape", code: "Escape", keyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  delete: { key: "Delete", code: "Delete", keyCode: 46 },
  space: { key: " ", code: "Space", keyCode: 32, text: " " },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  home: { key: "Home", code: "Home", keyCode: 36 },
  end: { key: "End", code: "End", keyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", keyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", keyCode: 34 },
};

/** Punctuation on a US layout: key -> [code, keyCode]. */
const PUNCT: Record<string, [string, number]> = {
  "-": ["Minus", 189],
  "=": ["Equal", 187],
  "[": ["BracketLeft", 219],
  "]": ["BracketRight", 221],
  ";": ["Semicolon", 186],
  "'": ["Quote", 222],
  ",": ["Comma", 188],
  ".": ["Period", 190],
  "/": ["Slash", 191],
  "\\": ["Backslash", 220],
  "`": ["Backquote", 192],
};

/** Most presses in one `key` action, so a model cannot queue an endless macro. */
export const MAX_KEYS = 20;

/** One combo like "ctrl+shift+k". Unknown keys throw. */
export function parseCombo(combo: string): KeyPress {
  const parts = combo.trim().split("+");
  if (parts.length === 0 || parts.some((p) => p === "")) throw new Error(`Unknown key "${combo}".`);
  const name = parts.pop() as string;
  let modifiers = 0;
  for (const m of parts) {
    const bit = MODIFIERS[m.toLowerCase()];
    if (bit === undefined) throw new Error(`Unknown key "${combo}": "${m}" is not ctrl, alt, shift or meta.`);
    modifiers |= bit;
  }
  const typing = (modifiers & (1 | 2 | 4)) === 0;
  const shift = (modifiers & 8) !== 0;

  const named = NAMED[name.toLowerCase()];
  if (named) {
    const press: KeyPress = { key: named.key, code: named.code, keyCode: named.keyCode, modifiers };
    if (named.text && typing) press.text = named.text;
    return press;
  }

  if (name.length === 1) {
    const lower = name.toLowerCase();
    if (lower >= "a" && lower <= "z") {
      const key = shift || name !== lower ? lower.toUpperCase() : lower;
      return { key, code: `Key${lower.toUpperCase()}`, keyCode: lower.toUpperCase().charCodeAt(0), modifiers, ...(typing ? { text: key } : {}) };
    }
    if (name >= "0" && name <= "9") {
      return { key: name, code: `Digit${name}`, keyCode: name.charCodeAt(0), modifiers, ...(typing ? { text: name } : {}) };
    }
    const p = PUNCT[name];
    if (p) return { key: name, code: p[0], keyCode: p[1], modifiers, ...(typing ? { text: name } : {}) };
  }
  throw new Error(`Unknown key "${name}". Use names like Enter, Tab, Escape, Backspace, ArrowDown, Space, a single character, or combos like ctrl+a.`);
}

/** A space separated sequence: "ctrl+a Delete". */
export function parseKeys(sequence: string): KeyPress[] {
  const combos = sequence.trim().split(/\s+/).filter(Boolean);
  if (combos.length === 0) throw new Error("key needs text such as \"Enter\" or \"ctrl+a\".");
  if (combos.length > MAX_KEYS) throw new Error(`key takes at most ${MAX_KEYS} presses per call.`);
  return combos.map(parseCombo);
}
