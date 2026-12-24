import js from '@eslint/js';
import globals from 'globals';

export default [
    { ignores: ['index.js', 'node_modules/'] },
    js.configs.recommended,
    {
        rules: {
            'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_$' }],
            'no-empty': ['error', { allowEmptyCatch: true }],
        },
    },
    {
        files: ['src/**/*.js'],
        languageOptions: {
            globals: { ...globals.browser, SillyTavern: 'readonly', toastr: 'readonly' },
        },
    },
    {
        files: ['tests/**/*.mjs', 'scripts/**/*.mjs', '*.config.js'],
        languageOptions: { globals: { ...globals.node, ...globals.browser } },
    },
];
