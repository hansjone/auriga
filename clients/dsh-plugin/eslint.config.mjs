import js from '@eslint/js';

/** Node-oriented flat config for the standalone plugin package. */
export default [
  // C owns and validates this immutable artifact; never rewrite bundled code.
  {
    ignores: [
      'node_modules/**',
      'src/generated/**',
      'ui/**',
      'dist/**',
      'shell-auth/**',
      // Vendored dream-skin — keep upstream shape for re-vendor diffs.
      'src/appearance/client-bundle.js',
      'src/appearance/host.js',
      // Generated classic ModuleLoader entry.
      'browser-entry.js',
    ],
  },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: {
        AbortController: 'readonly',
        Buffer: 'readonly',
        RequestInit: 'readonly',
        Response: 'readonly',
        TextEncoder: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        clearTimeout: 'readonly',
        clearInterval: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        process: 'readonly',
        setTimeout: 'readonly',
        setInterval: 'readonly',
      },
    },
    rules: {
      'no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: [
      'src/client.js',
      'src/login/**/*.js',
      'src/settings/**/*.js',
      'src/shell/**/*.js',
    ],
    languageOptions: {
      globals: {
        window: 'readonly',
        document: 'readonly',
        customElements: 'readonly',
        fetch: 'readonly',
        setTimeout: 'readonly',
        console: 'readonly',
        URL: 'readonly',
        localStorage: 'readonly',
        sessionStorage: 'readonly',
        navigator: 'readonly',
        queueMicrotask: 'readonly',
      },
    },
  },
];
