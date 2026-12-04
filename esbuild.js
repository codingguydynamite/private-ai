// @ts-check
"use strict";

// Bundles the extension entry point into dist/extension.js for VS Code to load.
// `vscode` is external because it is provided by the runtime, not the bundle.
const esbuild = require("esbuild");

/** @type {import('esbuild').BuildOptions} */
const options = {
  entryPoints: {extension:"src/extension.ts",mcp:"src/mcp/main.ts",uninstall:"src/uninstall/main.ts"},
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node18",
  outdir: "dist",
  external: ["vscode"],
  sourcemap: true,
  logLevel: "info"
};

esbuild.build(options).catch((err) => {
  console.error(err);
  process.exit(1);
});
