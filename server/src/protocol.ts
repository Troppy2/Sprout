/**
 * The Sprout wire protocol, v2 (native messaging). Shared by the MCP server, the
 * native host, and the extension, so it must not import anything from Node or
 * Chrome. Plumbing written by Claude (phase 2.0); change it only through a decision.
 *
 *   MCP server  --newline JSON over the pipe-->  host  --Chrome framing-->  extension
 *
 * Spec: .claude/plans/specs/01-native-messaging-transport.md
 */

export const PROTOCOL_VERSION = "sprout.v2";

/** The name registered with Chrome. Must match the host manifest and connectNative(). */
export const HOST_NAME = "com.sprout.host";

/** Chrome derives it from extension/manifest.json `key`; the host manifest allows only this origin. */
export const SPROUT_EXTENSION_ID = "njkdmnnddihonlemhncieneengnaijop";

/** Chrome refuses host-to-extension messages larger than this. */
export const MAX_TO_EXTENSION_BYTES = 1024 * 1024;

/** One newline-delimited pipe line may not exceed this (a screenshot fits with room). */
export const MAX_PIPE_LINE_BYTES = 48 * 1024 * 1024;

// --- Server <-> host (pipe) -------------------------------------------------

/** Host -> server, first line after connect. */
export interface ChallengeFrame {
  type: "challenge";
  nonce: string; // hex
}

/** Server -> host. `proof` = HMAC-SHA256(secret, host nonce), hex. */
export interface ProofFrame {
  type: "proof";
  proof: string;
  nonce: string; // the server's own challenge for the host
}

/** Host -> server. `proof` = HMAC-SHA256(secret, server nonce). */
export interface HostProofFrame {
  type: "host-proof";
  proof: string;
}

/** Server -> host after the handshake. `client` is MCP clientInfo.name. */
export interface HelloFrame {
  type: "hello";
  protocol: string;
  client: string;
  clientVersion: string;
  serverVersion: string;
  pid: number;
}

/** Host -> server: hello accepted. */
export interface WelcomeFrame {
  type: "welcome";
  clientId: number;
}

// --- Tool calls (both hops) -------------------------------------------------

/** A tool call. The host adds clientId before forwarding to the extension. */
export interface ToolFrame {
  type: "tool";
  requestId: number;
  clientId?: number;
  tool: string;
  args: Record<string, unknown>;
}

/** The answer. Exactly one of data or error. */
export interface ReplyFrame {
  type: "reply";
  requestId: number;
  clientId?: number;
  data?: unknown;
  error?: string;
}

// --- Host -> extension only -------------------------------------------------

export interface ClientJoinedFrame {
  type: "client-joined";
  clientId: number;
  client: string;
  clientVersion: string;
  serverVersion: string;
}

export interface ClientLeftFrame {
  type: "client-left";
  clientId: number;
}

/** Any side may send this when it refuses a frame; it never resolves a call. */
export interface ErrorFrame {
  type: "error";
  message: string;
}

export type PipeFrame = ChallengeFrame | ProofFrame | HostProofFrame | HelloFrame | WelcomeFrame | ToolFrame | ReplyFrame | ErrorFrame;
export type ExtensionFrame = ToolFrame | ReplyFrame | ClientJoinedFrame | ClientLeftFrame | ErrorFrame;
