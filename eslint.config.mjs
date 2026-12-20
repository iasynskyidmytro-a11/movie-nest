import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

const TYPESCRIPT_FILES = ["**/*.ts", "**/*.tsx", "**/*.mts"];

// The base rules that the compiler reports itself or that misread TypeScript
// syntax. The same block also switches four style rules on; those are not taken.
const coveredByCompiler = Object.fromEntries(
  Object.entries(
    nextTypescript.find(({ name }) => name === "typescript-eslint/eslint-recommended").rules,
  ).filter(([, level]) => level === "off"),
);

// Taken from the preset: ESLint refuses a plugin registered twice.
const jsxA11y = nextVitals.find(({ plugins }) => plugins?.["jsx-a11y"]).plugins["jsx-a11y"];

// The parser and the plugin of the TypeScript rules. The preset gives them to
// `.ts` and `.tsx` alone, so the block below hands them to `.mts` as well.
const typescript = nextVitals.find(({ plugins }) => plugins?.["@typescript-eslint"]);

// eslint-config-next 16 ships native flat configs, so it is imported directly.
//
// eslint-config-next 16 brings eslint-plugin-react-hooks 7, whose preset adds
// the React Compiler rule family. THIS PROJECT DOES NOT USE THE REACT COMPILER.
// Six of those rules report long-standing, working code. The findings were
// reviewed, not rewritten: making the code pass is a refactoring of its own
// and belongs to the decision to adopt the compiler. Every rule that is off or
// narrowed is listed below with what it reports here; when the compiler is
// adopted, they are switched back on one at a time.
//
// Untouched and on: rules-of-hooks, exhaustive-deps, set-state-in-render and
// the rest of the preset.
const eslintConfig = defineConfig([
  ...nextVitals,
  js.configs.recommended,
  {
    rules: {
      // `== null` stays allowed: it is the short test for null and undefined.
      eqeqeq: ["error", "always", { null: "ignore" }],
    },
  },
  {
    files: ["**/*.tsx"],
    rules: {
      ...jsxA11y.flatConfigs.recommended.rules,
      // `Image` is next/image: the preset's mapping, kept for all elements.
      "jsx-a11y/alt-text": ["error", { img: ["Image"] }],
    },
  },
  {
    // The browser's console is the visitor's: only warnings and errors belong
    // there. The server, the scripts and the tests write to a log or a
    // terminal, so their output is not restricted.
    files: ["app/**/*.tsx", "{components,contexts,hooks}/**/*.{ts,tsx}"],
    rules: { "no-console": ["error", { allow: ["warn", "error"] }] },
  },
  {
    files: TYPESCRIPT_FILES,
    plugins: typescript.plugins,
    languageOptions: {
      parser: typescript.languageOptions.parser,
      parserOptions: {
        // Some rules below read types. A TypeScript file that belongs to none
        // of these projects is an error, not a file that is silently skipped.
        project: ["./tsconfig.json", "./tsconfig.tests.json", "./tsconfig.scripts.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      ...coveredByCompiler,
      "no-unused-vars": "off",
      // Naming a property beside `...rest` is how it is left out of the copy.
      "@typescript-eslint/no-unused-vars": ["error", { ignoreRestSiblings: true }],
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/ban-ts-comment": "error",
      "@typescript-eslint/no-explicit-any": "error",
      // `void` is accepted as the mark of a promise nobody waits for. It
      // handles nothing: it says that the operation deals with its own failure.
      "@typescript-eslint/no-floating-promises": "error",
      // JSX attributes included: React drops the promise of an event handler.
      "@typescript-eslint/no-misused-promises": "error",
      // A value that is `any` - parsed JSON, a library without types - gets a
      // type or a check where it enters, before anything reads it.
      "@typescript-eslint/no-unsafe-argument": "error",
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-call": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/only-throw-error": "error",
      "@typescript-eslint/prefer-promise-reject-errors": "error",
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      "@typescript-eslint/use-unknown-in-catch-callback-variable": "error",
    },
  },
  {
    // A test reads an answer in order to compare it: a wrong field name fails
    // the assertion, and a type written by hand beside it would check nothing.
    // Vitest's own matchers (`expect.any()`) are `any` as well. The other
    // three stay on: they stop such a value before it enters the code under
    // test.
    files: ["__tests__/**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
    },
  },
  {
    // Off everywhere: these two say nothing about correctness without the
    // compiler.
    rules: {
      // setState called synchronously inside an effect (an extra render
      // pass) - the way most components here load their data.
      "react-hooks/set-state-in-effect": "off",
      // "The compiler could not keep this useMemo/useCallback as written."
      // Only meaningful when the compiler runs.
      "react-hooks/preserve-manual-memoization": "off",
    },
  },
  // The next four CAN point at real mistakes, so they stay on for the whole
  // code base and are switched off only in the files whose existing findings
  // were read one by one. New files are checked. When one of these files is
  // reworked, remove it from the list.
  {
    // Impure calls during render (Date.now(), Math.random()). Here:
    // "added in the last N days" counters, a cooldown label, a ref's initial
    // value.
    files: [
      "components/counters-bar.tsx",
      "components/dashboard.tsx",
      "components/discover-trending.tsx",
      "components/how-it-works.tsx",
      "components/people-explorer.tsx",
    ],
    rules: { "react-hooks/purity": "off" },
  },
  {
    // Reading or writing ref.current during render. Here: a paused
    // progress bar's width, a store created once in a ref.
    files: ["components/how-it-works.tsx", "contexts/media-status-context.tsx"],
    rules: { "react-hooks/refs": "off" },
  },
  {
    // Mutating props / state, or using a value before its declaration.
    // Here: an effect placed above the useState it calls.
    files: ["components/dashboard.tsx"],
    rules: { "react-hooks/immutability": "off" },
  },
  {
    // A component declared inside another component's render (it is
    // remounted on every render). Here: ViewToggle - a real, minor
    // defect: it is created anew on each render of the component around it.
    files: ["components/movie-search.tsx"],
    rules: { "react-hooks/static-components": "off" },
  },
  // `internal/` is a repository of its own and is absent in a fresh clone.
  globalIgnores(["node_modules/**", ".next/**", "out/**", "build/**", "coverage/**", "internal/**", "next-env.d.ts"]),
]);

export default eslintConfig;
