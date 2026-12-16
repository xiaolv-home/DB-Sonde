import hooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

// 新增规则仅拦截确定性代码错误。业务约束由 scripts/test-*.mjs 的回归测试覆盖。
export default [
  // 构建产物和第三方源码不归我们管
  { ignores: ["dist/**", ".vite-cache/**", "src-tauri/target/**", "src-tauri/third_party/**"] },
  {
    files: ["src/**/*.{ts,tsx}"],
    plugins: { "react-hooks": hooks },
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    linterOptions: {
      // 压着一条不存在的问题的注释也要报出来,免得又攒出一堆装样子的
      reportUnusedDisableDirectives: "error",
    },
    rules: {
      "no-dupe-keys": "error",
      "no-unreachable": "error",
      "no-const-assign": "error",
      "eqeqeq": ["error", "always", { null: "ignore" }],
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
    },
  },
  // 内联进离线 HTML 的 *.runtime.js 不走 tsc,必须由 ESLint 守住语法与未定义全局变量
  {
    files: ["src/**/*.runtime.js"],
    languageOptions: {
      ecmaVersion: 2020,
      sourceType: "script",
      globals: {
        globalThis: "readonly",
        window: "readonly",
        document: "readonly",
        navigator: "readonly",
        console: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
        requestAnimationFrame: "readonly",
        cancelAnimationFrame: "readonly",
        getComputedStyle: "readonly",
        ResizeObserver: "readonly",
        MutationObserver: "readonly",
        HTMLElement: "readonly",
        HTMLInputElement: "readonly",
        Node: "readonly",
        Blob: "readonly",
        Response: "readonly",
        CompressionStream: "readonly",
        URL: "readonly",
        TextEncoder: "readonly",
        Uint8Array: "readonly",
        DataView: "readonly",
        ArrayBuffer: "readonly",
        Intl: "readonly",
      },
    },
    rules: {
      "no-undef": "error",
      "no-unreachable": "error",
      "no-dupe-keys": "error",
      "no-redeclare": "error",
      "no-const-assign": "error",
    },
  },
];
