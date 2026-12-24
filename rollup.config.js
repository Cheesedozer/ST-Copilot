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
    onLog(level, log, handler) {
        // Everything ends up in one file, so an import cycle can run code before what it needs exists.
        if (log.code === 'CIRCULAR_DEPENDENCY') handler('error', log);
        else handler(level, log);
    },
};
