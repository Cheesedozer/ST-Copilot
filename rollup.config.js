export default {
    input: 'src/index.js',
    output: {
        file: 'index.js',
        format: 'iife',
        name: 'STCopilot',
        inlineDynamicImports: true,
    },
    // Host modules are loaded from the server at run time.
    external: [/^\/scripts\//],
};
