// Compresses the lightmap from bake-theater.py for the web: PNG in, WebP out, and copies its scales alongside.
//   node scripts/pack-bake.mjs <bake.png> public/theater/bake.webp
import sharp from "sharp";
import { copyFileSync, statSync } from "node:fs";

const [src, out] = process.argv.slice(2);
if (!src || !out) throw new Error("usage: node scripts/pack-bake.mjs <bake.png> <out.webp>");
// data, not a photo: each channel is a different light, so no lossy WebP (it halves colour resolution and mixes
// channels); near-lossless keeps them apart and still compresses the smooth gradients well
await sharp(src).webp({ nearLossless: true, quality: 60, effort: 6 }).toFile(out);
copyFileSync(src.replace(/\.png$/, ".json"), out.replace(/\.webp$/, ".json"));
console.log(out, Math.round(statSync(out).size / 1024), "KB");
