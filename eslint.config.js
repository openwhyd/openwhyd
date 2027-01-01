const js = require('@eslint/js');
const globals = require('globals');
const tseslint = require('typescript-eslint');
const prettierConfig = require('eslint-config-prettier');
const prettierPlugin = require('eslint-plugin-prettier');
const nodePlugin = require('eslint-plugin-n');
const { default: unicornPlugin } = require('eslint-plugin-unicorn');
const async = require('eslint-config-async');

module.exports = tseslint.config(
  {
    // Note: you can add files and globs to this list and to .prettierignore
    ignores: [
      '.*.js', // dot files, ignored by default with eslintrc
      'public/**/*-min.js',
      'public/**/*.min.js',
      'public/**/*jquery*.js',
      'public/js/dropzone.js',
      'public/js/md5.js',
      'public/js/mustache.js',
      'public/js/playem-all.js',
      'public/js/soundmanager2*.js',
      'public/press/js/sliderz.v1.js',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettierConfig,
  {
    plugins: {
      prettier: prettierPlugin,
      n: nodePlugin,
      unicorn: unicornPlugin,
    },
    languageOptions: {
      parserOptions: {
        project: 'tsconfig.json',
        ecmaVersion: 2019,
      },
      globals: {
        ...globals.browser,
        ...globals.mocha,
        ...globals.jest,
        ...globals.node,
        ...globals.es6,
      },
    },
    rules: {
      'prettier/prettier': 'error',
      // rules that SonarCloud checks too
      'prefer-object-spread': 'error',
      '@typescript-eslint/prefer-string-starts-ends-with': 'error',
      'unicorn/prefer-array-find': 'error',
      'unicorn/prefer-code-point': 'error',
      'unicorn/prefer-date-now': 'error',
      'unicorn/prefer-includes': 'error',
      'unicorn/prefer-set-has': 'error',
      'n/prefer-node-protocol': 'error', // e.g. require('node:http') instead of require('http'), as expected by SonarCloud
      '@typescript-eslint/no-deprecated': 'warn',
      '@typescript-eslint/no-floating-promises': 'warn', // as expected by SonarCloud
      // rules that became stricter or were added in ESLint 9 / typescript-eslint 8: keep legacy behavior
      '@typescript-eslint/no-unused-expressions': 'warn',
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { caughtErrors: 'none' }],
    },
  },
  {
    // Tolerate (as warnings) non critical issues on legacy JavaScript files, by default
    files: ['**/*.js'],
    rules: {
      'prefer-const': 'warn',
      'no-inner-declarations': ['warn', 'functions'],
      '@typescript-eslint/ban-ts-comment': 'warn',
      '@typescript-eslint/no-var-requires': 'off',
    },
  },
  {
    // Tolerate (as warnings) additional non critical issues on legacy front-end code and non-production code
    files: [
      'config/**/*.js',
      'misc/**/*.js',
      'public/**/*.js',
      'scripts/**/*.js',
      'test/**/*.js',
    ],
    rules: {
      'no-undef': 'warn',
      'no-redeclare': 'warn',
      '@typescript-eslint/no-empty-function': 'warn',
      '@typescript-eslint/no-unused-vars': 'warn',
      '@typescript-eslint/no-this-alias': 'warn',
    },
  },
  {
    // The bookmarklet is generated in two copies => SonarCloud considers any change as duplicated code.
    // TODO: enable these rules after excluding these files from duplication detection.
    files: [
      'public/js/bookmarklet*.{js,ts}',
      'misc/BrowserExt/**/bookmarklet.js',
    ],
    rules: {
      'prefer-object-spread': 'off',
      '@typescript-eslint/prefer-string-starts-ends-with': 'off',
      'unicorn/prefer-date-now': 'off',
      'unicorn/prefer-includes': 'off',
    },
  },
  {
    // Prevent unhandled rejections in directories that don't have any floating promise yet.
    // To be extended to the other ones, once their warnings are fixed.
    files: [
      'app/{api-v2,domain,features,infrastructure,lib,workers}/**/*.{js,ts}',
      'test/{functional,unit}/**/*.js',
    ],
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },
  {
    // Enforce stricter rules on domain / business logic
    files: ['app/domain/**/*.js', 'app/domain/**/*.ts'],
    extends: [...async.base, ...async.node, ...async.typescript],
    rules: {
      'prefer-const': 'error',
      'no-return-await': 'error',
    },
  },
);
