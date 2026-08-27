import { app } from "electron";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";

/**
 * Patch the console methods so that, in addition to their normal behavior,
 * everything logged also gets appended to <userData>/console.log. This lets
 * us inspect console output from a packaged app, where there's no attached
 * terminal.
 *
 * Must be imported before any other app module so that logging is in place
 * before those modules' own top-level code runs.
 */
const logPath = join(app.getPath("userData"), "console.log");

// Start each session with an empty log file.
writeFileSync(logPath, "");

const methods = ["log", "warn", "error", "info", "debug"];

for (const method of methods) {
  const original = console[method].bind(console);
  console[method] = (...args) => {
    original(...args);
    writeToLogFile(args);
  };
}

function writeToLogFile(args) {
  const message = args
    .map((arg) => (typeof arg === "string" ? arg : inspect(arg)))
    .join(" ");
  try {
    appendFileSync(logPath, `${message}\n`);
  } catch {
    // Nowhere left to report this failure.
  }
}
