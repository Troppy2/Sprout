import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

// chess.html is the wait_for demo page (phase 4.12): the human plays white,
// the agent plays black. The rules engine is a pure <script id="engine"> block
// so these checks can run it without a browser.
const PAGES = new URL("../../fixtures/pages/", import.meta.url);
const read = (name: string) => readFileSync(new URL(name, PAGES), "utf8");
const html = read("chess.html");

interface Engine {
  start(): unknown;
  legalMoves(pos: unknown): Array<{ from: string; to: string; promo?: string }>;
  play(pos: unknown, from: string, to: string, promo?: string): { pos: unknown; san: string };
  status(pos: unknown): string;
  fromFen(fen: string): unknown;
}

function engine(): Engine {
  const src = html.match(/<script id="engine">([\s\S]*?)<\/script>/)?.[1];
  if (!src) throw new Error("no engine block");
  const sandbox: Record<string, unknown> = {};
  runInNewContext(`${src}\nthis.ChessEngine = ChessEngine;`, sandbox);
  return sandbox.ChessEngine as Engine;
}

function perft(e: Engine, pos: unknown, depth: number): number {
  if (depth === 0) return 1;
  let n = 0;
  for (const m of e.legalMoves(pos)) n += perft(e, e.play(pos, m.from, m.to, m.promo).pos, depth - 1);
  return n;
}

function playAll(e: Engine, moves: Array<[string, string, string?]>, pos = e.start()) {
  const san: string[] = [];
  for (const [from, to, promo] of moves) {
    const r = e.play(pos, from, to, promo);
    pos = r.pos;
    san.push(r.san);
  }
  return { pos, san };
}

describe("chess.html (wait_for demo fixture)", () => {
  it("is linked from the fixture index and loads nothing from outside", () => {
    expect(read("index.html")).toContain('href="/chess.html"');
    expect(html).not.toMatch(/<script[^>]+src=|<link[^>]+href="http/);
  });

  it("has the labelled move list (with a heading, so the region survives the page map), a status line, clocks and squares", () => {
    expect(html).toMatch(/<section[^>]*aria-label="Moves"/);
    expect(html).toMatch(/<h2[^>]*>Moves<\/h2>/);
    expect(html).toContain('id="status"');
    expect(html).toMatch(/id="clock-white"/);
    expect(html).toMatch(/id="clock-black"/);
    expect(html).toMatch(/aria-label", `\$\{sq\}, \$\{/); // squares labelled like "e2, white pawn"
  });

  it("supports the query flags", () => {
    for (const flag of ["hidden", "delay", "reload", "injection"]) expect(html).toContain(`params.get("${flag}")`);
  });

  it("counts legal moves correctly (perft 1 to 3 from the start)", () => {
    const e = engine();
    expect(perft(e, e.start(), 1)).toBe(20);
    expect(perft(e, e.start(), 2)).toBe(400);
    expect(perft(e, e.start(), 3)).toBe(8902);
  });

  it("handles castling, en passant and promotion (perft 'kiwipete' depth 2 = 2039)", () => {
    const e = engine();
    const kiwi = e.fromFen("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1");
    expect(perft(e, kiwi, 1)).toBe(48);
    expect(perft(e, kiwi, 2)).toBe(2039);
  });

  it("writes moves in SAN", () => {
    const e = engine();
    const { san } = playAll(e, [
      ["e2", "e4"], ["d7", "d5"], ["e4", "d5"], ["g8", "f6"], ["g1", "f3"], ["f6", "d5"], ["f1", "c4"], ["c8", "g4"], ["e1", "g1"],
    ]);
    expect(san).toEqual(["e4", "d5", "exd5", "Nf6", "Nf3", "Nxd5", "Bc4", "Bg4", "O-O"]);
  });

  it("knows check, checkmate and stalemate", () => {
    const e = engine();
    const mate = playAll(e, [["f2", "f3"], ["e7", "e5"], ["g2", "g4"], ["d8", "h4"]]);
    expect(mate.san.at(-1)).toBe("Qh4#");
    expect(e.status(mate.pos)).toBe("Checkmate, black wins");
    expect(e.status(e.fromFen("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"))).toBe("Stalemate, draw");
    expect(e.status(e.fromFen("4k3/8/8/8/8/8/8/4R1K1 b - - 0 1"))).toBe("Black to move, check");
    expect(e.status(e.start())).toBe("White to move");
  });

  it("promotes (queen by default) and en passant captures", () => {
    const e = engine();
    const p = e.play(e.fromFen("7k/P7/8/8/8/8/8/K7 w - - 0 1"), "a7", "a8");
    expect(p.san).toBe("a8=Q+");
    const n = e.play(e.fromFen("7k/P7/8/8/8/8/8/K7 w - - 0 1"), "a7", "a8", "n");
    expect(n.san).toBe("a8=N");
    const ep = playAll(e, [["e2", "e4"], ["a7", "a6"], ["e4", "e5"], ["d7", "d5"], ["e5", "d6"]]);
    expect(ep.san.at(-1)).toBe("exd6");
  });
});
