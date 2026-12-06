/**
 * Native host entry. Chrome starts this process (through the launcher the
 * installer writes) when the extension calls connectNative("com.sprout.host"),
 * and closes its stdin when the extension disconnects or Chrome exits.
 *
 * TRAP: stdout is the Chrome channel. Never console.log in the host; one stray
 * byte corrupts every later frame. Log with console.error.
 */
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
  // Listen first, write the file second: if another host owns the pipe, its
  // secret file must stay intact.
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
