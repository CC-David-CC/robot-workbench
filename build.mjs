import {cp, mkdir} from 'node:fs/promises';
import {build} from 'esbuild';

await mkdir('dist', {recursive: true});
await build({
  entryPoints: ['index.mjs'],
  outfile: 'dist/index.mjs',
  bundle: true,
  format: 'esm',
  target: 'es2022',
  legalComments: 'eof',
});
await cp('assets', 'dist/assets', {recursive: true});
