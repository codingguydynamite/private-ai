// @ts-check
"use strict";

const tseslint = require("typescript-eslint");

module.exports = tseslint.config(
  {
    ignores: ["dist/**", "out/**", "node_modules/**", "*.map"]
  },
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.ts", "test/**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error"
    }
  },
  {
    // core and git must never import the vscode module; only ui and the
    // extension entry point may. Enforced via no-restricted-imports.
    files: ["src/core/**/*.ts", "src/git/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["vscode"],
              message:
                "Importing 'vscode' is only allowed in src/ui/** and src/extension.ts."
            }
          ]
        }
      ]
    }
  }
);
