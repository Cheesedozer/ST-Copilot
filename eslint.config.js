import js from '@eslint/js';
import globals from 'globals';

export default [
    { ignores: ['index.js', 'node_modules/'] },
    js.configs.recommended,
    {
        rules: {
            'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true, varsIgnorePattern: '^_(content|patches|payload|file)$' }],
            // Control characters delimit placeholders in the Markdown renderer; a BOM is matched on purpose.
            'no-control-regex': 'off',
            'no-irregular-whitespace': ['error', { skipRegExps: true }],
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
        languageOptions: { globals: { ...globals.node, ...globals.browser, SillyTavern: 'readonly' } },
    },
];
