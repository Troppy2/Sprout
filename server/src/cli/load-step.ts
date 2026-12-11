/**
 * Chrome will not let a script load an unpacked extension, so setup does the
 * two things it can: put the folder path on the clipboard and open the
 * extensions page. Neither is allowed to fail the install.
 */
export interface LoadStepOptions {
  platform: NodeJS.Platform;
  extension: string;
  run: (command: string, args: string[], input?: string) => void;
}

const PAGE = "chrome://extensions";

export function prepareLoadStep({ platform, extension, run }: LoadStepOptions): { copied: boolean; opened: boolean } {
  const attempt = (command: string, args: string[], input?: string): boolean => {
    try {
      run(command, args, input);
      return true;
    } catch {
      return false;
    }
  };
  if (platform === "win32") {
    return {
      copied: attempt("clip", [], extension),
      opened: attempt("cmd", ["/c", "start", "", "chrome", PAGE]),
    };
  }
  if (platform === "darwin") {
    return {
      copied: attempt("pbcopy", [], extension),
      opened: attempt("open", ["-a", "Google Chrome", PAGE]),
    };
  }
  // Linux: launching a browser from here could block setup until it closes.
  return {
    copied: attempt("wl-copy", [], extension) || attempt("xclip", ["-selection", "clipboard"], extension),
    opened: false,
  };
}
