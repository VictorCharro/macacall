// Copia o RNNoise (worklet + wasm) de node_modules pra public/noise/, pra
// ser servido pelo próprio site (sem CDN de terceiro). Roda sozinho depois
// do `npm install` e antes do `build`. public/noise/ fica fora do git.
// (O DeepFilterNet não precisa: o Next acha os arquivos dele pelo
// `new URL(..., import.meta.url)` da biblioteca e publica com hash.)
import { copyFileSync, mkdirSync, existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const nm = (p) => join(root, "node_modules", p);
const out = (p) => join(root, "public", "noise", p);

const files = [
  // RNNoise (xiph, BSD-3) em wasm pela shiguredo (Apache-2.0), worklet da
  // sapphi-red (MIT).
  ["@sapphi-red/web-noise-suppressor/dist/rnnoise/workletProcessor.js", "rnnoise/worklet.js"],
  ["@sapphi-red/web-noise-suppressor/dist/rnnoise.wasm", "rnnoise/rnnoise.wasm"],
  ["@sapphi-red/web-noise-suppressor/dist/rnnoise_simd.wasm", "rnnoise/rnnoise_simd.wasm"],
  ["@sapphi-red/web-noise-suppressor/LICENSE", "rnnoise/LICENSE-web-noise-suppressor.txt"],
];

for (const [from, to] of files) {
  const src = nm(from);
  if (!existsSync(src)) {
    console.error(`[noise-assets] faltando ${from} (rodou npm install?)`);
    process.exit(1);
  }
  mkdirSync(dirname(out(to)), { recursive: true });
  copyFileSync(src, out(to));
}

writeFileSync(
  out("README.txt"),
  [
    "Arquivos gerados por scripts/copy-noise-assets.mjs (não editar).",
    "rnnoise/: RNNoise (Xiph.Org, BSD-3-Clause), wasm de @shiguredo/rnnoise-wasm",
    "  (Apache-2.0), worklet de @sapphi-red/web-noise-suppressor (MIT).",
    "",
  ].join("\n"),
);
console.log(`[noise-assets] ${files.length} arquivos em public/noise/`);
