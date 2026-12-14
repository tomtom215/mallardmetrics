// The dashboard and tracker are served as written, so nothing but this and a
// browser notices a misspelt name.
import js from '@eslint/js';
import globals from 'globals';

const rules = { ...js.configs.recommended.rules, 'no-unused-vars': ['error', { caughtErrors: 'none' }] };
export default [
  { files: ['src/dashboard/assets/*.js'], ignores: ['**/preact.js', '**/htm.js'], rules,
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: globals.browser } },
  { files: ['tracking/*.js', 'src/dashboard/assets/theme.js'], rules,
    languageOptions: { ecmaVersion: 2015, sourceType: 'script', globals: globals.browser } },
];
