export type ApprovalNeed = "look" | "act" | "move" | "scan" | ConfirmNeed;
/** One-off confirms (policy/confirm.ts): answered by message with the prompt id, nothing stored. */
export type ConfirmNeed = "submit" | "echo" | "login";
const CONFIRM_NEEDS: readonly string[] = ["submit", "echo", "login"];

export interface ApprovalRequest {
  origin: string;
  need: ApprovalNeed;
  detail?: string;
  /** need=move: the origin the agent read before (or "unknown" when the taint could not be read). */
  from?: string;
  /** need=move: whose pin to move. */
  agent?: string;
  /** need=scan: the scan cache key of the page version the user is answering for. */
  key?: string;
  /** need=scan: rule ids that fired. Shown via the rubric's own text, never page text. */
  rules?: string[];
  /** need=submit|echo|login: the random id the waiting worker listens for. */
  id?: string;
}

const MAX_DETAIL = 200;
const MAX_AGENT = 120;

function webOrigin(value: string | null): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.origin !== value) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/** Every value is untrusted text: the page can influence detail, so it is only ever set with textContent. */
export function parseApproval(search: string): ApprovalRequest | null {
  const params = new URLSearchParams(search);
  const origin = webOrigin(params.get("origin"));
  if (!origin) return null;

  const raw = params.get("need");
  const need: ApprovalNeed =
    raw === "act" || raw === "move" || raw === "scan" || (raw !== null && CONFIRM_NEEDS.includes(raw)) ? (raw as ApprovalNeed) : "look";
  const detail = params.get("detail")?.slice(0, MAX_DETAIL) || undefined;
  const request: ApprovalRequest = { origin, need, detail };

  if (need === "move") {
    const fromRaw = params.get("from");
    const from = fromRaw === "unknown" ? "unknown" : webOrigin(fromRaw);
    const agent = params.get("agent");
    if (!from || agent === null || agent.length > MAX_AGENT) return null;
    request.from = from;
    request.agent = agent;
  }

  if (need === "scan") {
    const key = params.get("key");
    const page = key?.split("|")[1];
    let pageOrigin: string | null = null;
    try {
      pageOrigin = page ? new URL(page).origin : null;
    } catch {
      pageOrigin = null;
    }
    // The key must be for this origin, so the window cannot be pointed at another site's verdict.
    if (!key || pageOrigin !== origin) return null;
    request.key = key;
    request.rules = (params.get("rules") ?? "").split(",").filter((r) => /^[a-z-]{1,40}$/.test(r)).slice(0, 12);
  }
  if (CONFIRM_NEEDS.includes(need)) {
    const id = params.get("id");
    if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return null;
    request.id = id;
  }
  return request;
}

/**
 * The words for a one-off confirm. Sprout writes the sentence; `detail` (which
 * can come from the page) is only quoted inside it, and is set with textContent.
 */
export function confirmCopy(request: ApprovalRequest): { title: string; lead: string } {
  const detail = request.detail ?? "";
  if (request.need === "echo") {
    return { title: "Text from a web page", lead: `This text came from ${request.origin}: "${detail}". Use it?` };
  }
  if (request.need === "login") {
    return { title: "Use a saved login", lead: `Let agents sign in to ${request.origin} as ${detail}?` };
  }
  return { title: "Confirm a submit", lead: detail ? `An AI agent wants to press "${detail}" on` : "An AI agent wants to submit a form on" };
}
