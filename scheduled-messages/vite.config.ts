import { defineConfig } from "vitest/config";

export default defineConfig({
  publicDir: false,
  oxc: { jsx: { runtime: "classic" } },
  build: {
    outDir: ".",
    emptyOutDir: false,
    copyPublicDir: false,
    lib: { entry: "src/index.tsx", formats: ["es"], fileName: () => "plugin.js" },
    rolldownOptions: { output: { codeSplitting: false } },
    minify: false,
  },
  test: { environment: "jsdom" },
  plugins: [
    {
      name: "plugin-contract",
      enforce: "pre",
      apply: "build",
      resolveId(id) {
        if (
          /^react(?:-dom)?(?:\/|$)/.test(id) ||
          id === "@buzz/author" ||
          id.startsWith("@deepseek-ai/cordis")
        )
          throw new Error(
            "Buzz supplies React and plugin services at runtime. Use type-only imports.",
          );
      },
      generateBundle(_options, bundle) {
        const outputs = Object.values(bundle);
        const module = outputs[0];
        if (
          outputs.length !== 1 ||
          module?.type !== "chunk" ||
          module.fileName !== "plugin.js" ||
          module.imports.length ||
          module.dynamicImports.length ||
          (module.referencedFiles?.length ?? 0)
        )
          throw new Error("A Buzz plugin is one self-contained plugin.js module");
        if (!module.exports.includes("apply"))
          throw new Error("plugin.js must export apply(ctx)");
      },
    },
  ],
});
