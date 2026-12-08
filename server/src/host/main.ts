import type net from "node:net";
import { pipePath } from "../paths.js";
import type { ExtensionFrame } from "../protocol.js";
import { encodeFrame, FrameReader } from "./framing.js";
import { startPipeServer } from "./pipe-server.js";
import { Router } from "./router.js";
import { newSecret, removeSessionSecret, writeSessionSecret } from "./session.js";

function toExtension(frame: ExtensionFrame): void {
  process.stdout.write(encodeFrame(frame));
}

process.on("uncaughtException", (error) => console.error("[sprout-host] uncaught:", error));

process.on("unhandledRejection", (error) => console.error("[sprout-host] unhandled rejection:", error));

async function main(): Promise<void> {
  const router = new Router({ toExtension });
  let pipe: net.Server;
  const secret = newSecret();
  try {
    pipe = await startPipeServer({
      pipePath: pipePath(),
      secret,
      onClient: (connection, hello) => router.addClient(connection, hello),
    });
  } catch (error) {
    toExtension({
      type: "error",
      message: `Sprout host could not open its pipe: ${(error as Error).message}. Is Sprout running in another Chrome profile?`,
    });
    process.exit(1);
  }
  writeSessionSecret(secret);
  const reader = new FrameReader();
  process.stdin.on("data", (chunk: Buffer) => {
    for (const frame of reader.push(chunk)) router.fromExtension(frame);
  });

  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    router.closeAll("Chrome closed the Sprout host");
    removeSessionSecret();
    pipe.close();
    process.exit(0);
  };
  process.stdin.on("end", shutdown);
  process.stdin.on("close", shutdown);
}

void main();