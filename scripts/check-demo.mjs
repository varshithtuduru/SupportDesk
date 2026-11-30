/**
 * Offline startup regression check for the portable demo.
 *
 * It renders the actual client component with the same React aliases used by
 * build-demo.mjs. This catches duplicate/incompatible React runtimes and JSX
 * startup failures before a broken browser bundle is delivered.
 *
 * Run with the same optional SUPPORTDESK_ESBUILD_PATH and
 * SUPPORTDESK_DEPENDENCIES variables as the portable build.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { demoAliases, assertSingleReactRuntime } from "./demo-build-config.mjs";

const require = createRequire(import.meta.url);
const esbuild = process.env.SUPPORTDESK_ESBUILD_PATH
  ? require(process.env.SUPPORTDESK_ESBUILD_PATH)
  : require("esbuild");
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// The generated test remains in memory. No browser, network, or persistent test
// records are involved. Effects do not run during the server-rendered smoke test.
const result = await esbuild.build({
  absWorkingDir: projectRoot,
  stdin: {
    contents: `
      import assert from "node:assert/strict";
      import { createElement, version } from "react";
      import { renderToString } from "react-dom/server";
      import SupportDeskClient from "./app/supportdesk-client.tsx";

      const html = renderToString(createElement(SupportDeskClient));
      assert.match(html, /<h1>SupportDesk<\\/h1>/, "The application heading must render.");
      assert.match(html, /Getting your campus workspace ready\\./, "The initial loading screen must render.");
      assert.match(html, /sd-loading/, "The rendered output must contain the app loading view.");
      assert.doesNotMatch(html, /\\[object Object\\]/, "React elements must render as markup.");
      console.log("PASS: SupportDesk startup renders with React " + version + ".");
    `,
    loader: "tsx",
    resolveDir: projectRoot,
    sourcefile: "supportdesk-startup-check.tsx",
  },
  bundle: true,
  write: false,
  metafile: true,
  platform: "node",
  format: "cjs",
  jsx: "automatic",
  target: "node22",
  alias: demoAliases,
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "silent",
});

assertSingleReactRuntime(result.metafile);
const output = result.outputFiles.find(file => file.path.endsWith(".js")) ?? result.outputFiles[0];
if (!output) throw new Error("The startup check did not produce a JavaScript bundle.");

try {
  const stdout = execFileSync(process.execPath, ["--input-type=commonjs"], {
    cwd: projectRoot,
    input: output.text,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true,
  });
  process.stdout.write(stdout);
} catch (error) {
  if (error.stderr) process.stderr.write(String(error.stderr));
  throw new Error("SupportDesk failed its startup render check.", { cause: error });
}
