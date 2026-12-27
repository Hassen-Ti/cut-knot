import * as esbuild from 'esbuild'

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  // Binaries cannot be bundled: they are read from node_modules, unpacked next to the app.
  external: ['electron', '@duckdb/node-bindings', 'koffi'],
  sourcemap: true,
  logLevel: 'info',
}

await esbuild.build({
  ...shared,
  entryPoints: ['electron/main.ts'],
  outfile: 'dist-electron/main.cjs',
})

await esbuild.build({
  ...shared,
  entryPoints: ['electron/preload.ts'],
  outfile: 'dist-electron/preload.cjs',
})

await esbuild.build({
  ...shared,
  entryPoints: ['electron/engine/main.ts'],
  outfile: 'dist-electron/engine.cjs',
})
