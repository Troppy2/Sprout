import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { callExtension, HOST_UNAVAILABLE_MESSAGE, PipeError, setClientIdentity } from "./pipe.js";
import {
  computerInput,
  navigateInput,
  pingInput,
  tabsContextInput,
  tabsCreateInput,
} from "./schemas.js";

// Instructions are sent to the client during the MCP handshake. They teach the
// model how to behave, not just which tools exist. Keep this list in step with
// the tools that are actually registered (BB-010).
const INSTRUCTIONS = `You drive the user's real Chrome browser through the Sprout extension. Work like a careful human browsing on the user's behalf.

Before acting:
- Call tabs_context to see what is open in the Sprout group, open a tab with tabs_create, then navigate it.
- Look at the page with computer {action:"screenshot"} before you report what is on it.
- Wait for pages to finish loading before you act.

After acting:
- Verify the result with another screenshot. Do not assume a click or navigation worked.
- If a tool fails, report the error plainly. Do not guess or silently retry.

Safety:
- Ask the user before anything that buys, sends, deletes, publishes, or shares personal information.
- Never type passwords, one-time codes, or payment details. Stop and hand off to the user.
- Never solve CAPTCHAs or bypass bot protection.
- Respect site terms of service. If a site prohibits automated access, stop and hand off.

Stay inside the Sprout tab group unless the user explicitly hands you another tab.`;

const server = new McpServer(
  { name: "sprout", version: "0.1.0" },
  { instructions: INSTRUCTIONS },
);

/** Base64 bytes. 8MB is far above a 1280px JPEG q70 and well under the frame cap. */
const MAX_SCREENSHOT_BASE64 = 8_000_000;

type ToolContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function errorResult(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

/** The extension answered with something the server cannot use. */
class InvalidResponseError extends Error {
  readonly code = "invalid_response";
}

/** Turns pipe failures into something the model can act on (BB-011). Never throws. */
function toErrorResult(error: unknown) {
  if (error instanceof PipeError) {
    if (error.code === "host_unavailable") return errorResult(HOST_UNAVAILABLE_MESSAGE);
    if (error.code === "extension_error") return errorResult(`Sprout: ${error.message}`);
    return errorResult(`Sprout error (${error.code}): ${error.message}`);
  }
  if (error instanceof InvalidResponseError) {
    return errorResult(`Sprout error (invalid_response): ${error.message}`);
  }
  return errorResult(`Sprout error: ${error instanceof Error ? error.message : String(error)}`);
}

function describeUnknown(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "ok";
  return JSON.stringify(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asTabList(value: unknown) {
  if (!Array.isArray(value)) {
    throw new InvalidResponseError("The extension did not return a tab list.");
  }
  return value.map((tab) => {
    if (!isRecord(tab)) {
      throw new InvalidResponseError("The extension returned a malformed tab entry.");
    }
    return {
      tabId: Number(tab.tabId),
      url: typeof tab.url === "string" ? tab.url : "",
      title: typeof tab.title === "string" ? tab.title : "",
    };
  });
}

// A round trip to the extension. Proves the stdio side, the bridge, and the
// service worker are all wired together.
server.registerTool(
  "ping",
  {
    title: "Ping",
    description:
      "Check that the Sprout extension is connected. Returns pong from the browser.",
    inputSchema: pingInput,
  },
  async ({ message }) => {
    try {
      const result = await callExtension({
        tool: "ping",
        args: message === undefined ? {} : { message },
      });
      return textResult(describeUnknown(result));
    } catch (error) {
      return toErrorResult(error);
    }
  },
);

server.registerTool(
  "tabs_context",
  {
    title: "Tabs context",
    description:
      "List the tabs the agent may touch. Only tabs in the green Sprout group are returned.",
    inputSchema: tabsContextInput,
  },
  async () => {
    try {
      const tabs = asTabList(await callExtension({ tool: "tabs_context" }));

      if (tabs.length === 0) {
        return textResult("No Sprout tabs are open. Use tabs_create to open one.");
      }

      const lines = tabs.map((tab) => `- tabId ${tab.tabId}: ${tab.title || "(no title)"} - ${tab.url}`);
      return textResult(`Sprout tabs:\n${lines.join("\n")}`);
    } catch (error) {
      return toErrorResult(error);
    }
  },
);

server.registerTool(
  "tabs_create",
  {
    title: "Create tab",
    description:
      'Open a new tab inside the green Sprout group. Use it before navigate. Only http: and https: URLs are allowed (default "about:blank").',
    inputSchema: tabsCreateInput,
  },
  async ({ url }) => {
    try {
      const result = await callExtension({
        tool: "tabs_create",
        args: url === undefined ? {} : { url },
      });

      if (!isRecord(result) || typeof result.tabId !== "number") {
        throw new InvalidResponseError("The extension did not return the new tab id.");
      }

      return textResult(
        `Opened tab ${result.tabId}${typeof result.url === "string" ? ` at ${result.url}` : ""} in the Sprout group.`,
      );
    } catch (error) {
      return toErrorResult(error);
    }
  },
);

server.registerTool(
  "navigate",
  {
    title: "Navigate",
    description:
      'Load an http: or https: URL in a Sprout tab, or pass "back" / "forward". Waits for the load event, then returns the final URL and title.',
    inputSchema: navigateInput,
  },
  async ({ tabId, url }) => {
    try {
      const result = await callExtension({ tool: "navigate", args: { tabId, url } });

      if (!isRecord(result)) {
        throw new InvalidResponseError("The extension did not return the navigation result.");
      }

      const finalUrl = typeof result.url === "string" ? result.url : url;
      const title = typeof result.title === "string" ? result.title : "(no title)";
      return textResult(`Navigated to ${finalUrl}\nTitle: ${title}`);
    } catch (error) {
      return toErrorResult(error);
    }
  },
);

server.registerTool(
  "computer",
  {
    title: "Computer",
    description:
      "Take a screenshot of a Sprout tab. The image is downscaled to at most 1280px wide and returned with its scale factor so coordinates map back.",
    inputSchema: computerInput,
  },
  async ({ tabId }) => {
    try {
      const result = await callExtension({ tool: "computer", args: { tabId, action: "screenshot" } });

      if (!isRecord(result) || typeof result.image !== "string") {
        throw new InvalidResponseError("The extension did not return screenshot data.");
      }

      if (result.image.length > MAX_SCREENSHOT_BASE64) {
        throw new InvalidResponseError("The extension returned a screenshot larger than Sprout allows.");
      }

      const width = Number(result.width);
      const height = Number(result.height);
      const scale = Number(result.scale);

      const content: ToolContent[] = [
        // Pinned format: never let the extension choose what the client renders.
        { type: "image", data: result.image, mimeType: "image/jpeg" },
        {
          type: "text",
          text: `Screenshot of tab ${tabId}: ${width}x${height}px, scale ${scale}. Coordinates in the image divide by ${scale} to map back to CSS pixels.`,
        },
      ];

      return { content };
    } catch (error) {
      return toErrorResult(error);
    }
  },
);

// 2.5 (#10): the client owns our lifetime. Nothing but stdin closing may end
// the process; a stray rejection or a throw in a handler is logged and survived.
process.on("unhandledRejection", (reason) => {
  console.error("Sprout: unhandled rejection (kept running):", reason);
});
process.on("uncaughtException", (error) => {
  console.error("Sprout: uncaught exception (kept running):", error);
});

// Test hook for the resilience suite: proves the handler above keeps us alive.
if (process.env.SPROUT_TEST_HOOKS === "1") {
  server.registerTool(
    "__test_throw",
    { title: "test", description: "test only", inputSchema: {} },
    async () => {
      void Promise.reject(new Error("test: unhandled rejection"));
      throw new Error("test: handler threw");
    },
  );
}

async function main(): Promise<void> {
  const shutdown = () => process.exit(0);
  process.stdin.on("end", shutdown);
  process.stdin.on("close", shutdown);

  // clientInfo arrives with initialize; the host shows it in the dashboard and
  // names the agent's tab group after it (2.8).
  server.server.oninitialized = () => {
    const info = server.server.getClientVersion();
    setClientIdentity({ client: info?.name ?? "unknown", clientVersion: info?.version ?? "unknown" });
  };

  const transport = new StdioServerTransport();
  transport.onclose = shutdown;
  await server.connect(transport);
  console.error("Sprout MCP server ready on stdio");
}

main().catch((error) => {
  // Only reachable if stdio itself cannot start; there is nothing to serve.
  console.error("Sprout failed to start:", error);
  process.exit(1);
});
