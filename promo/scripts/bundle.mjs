// One webpack bundle for every script here.
import { bundle } from "@remotion/bundler";
import { fileURLToPath } from "node:url";
export const here = (path) => fileURLToPath(new URL(path, import.meta.url));
export const bundled = () =>
  bundle({
    entryPoint: here("../src/index.tsx"),
    // The app's own files are outside this package: they find React here.
    webpackOverride: (config) => ({ ...config, resolve: { ...config.resolve, modules: [here("../node_modules"), "node_modules"] } }),
  });
