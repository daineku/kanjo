/**
 * Derives the LAPFIRE web assets from the approved wordmark.
 *
 *   npm run assets:lapfire
 *
 * SOURCE OF TRUTH: IMAGES/LAPFIRE Motorsport Wordmark.png (2172x724, RGBA,
 * white letters with a black key line on a transparent ground). It is never
 * modified. Nothing here redraws, recolours or decorates the mark:
 *
 *   wordmark   the source cropped to its opaque bounds (plus a 12px clear
 *              margin so the key line is never cut) and resized with Lanczos.
 *              Lossless PNG, alpha preserved. next/image serves it as
 *              AVIF/WebP at the size each layout asks for.
 *   social     1200x630, the existing hero photograph cropped to that frame,
 *              evenly dimmed so the white mark reads, with the unmodified
 *              wordmark centred on it. A flat dim on the photograph - no
 *              gradient, shadow, outline or glow is applied to the mark.
 *
 * NO FAVICON IS DERIVED. The mark is a horizontal wordmark with no standalone
 * symbol; squeezing it into a square would alter the identity. app/icon.png
 * stays as it is until a dedicated LAPFIRE icon is supplied.
 */
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import sharp from 'sharp'

const ROOT = process.cwd()
const SOURCE = path.join(ROOT, 'IMAGES', 'LAPFIRE Motorsport Wordmark.png')
const BRAND = path.join(ROOT, 'public', 'media', 'brand')
const OG = path.join(ROOT, 'public', 'media', 'og')
const MARGIN = 12

await mkdir(BRAND, { recursive: true })
await mkdir(OG, { recursive: true })

// The opaque bounds, measured rather than assumed.
const { data, info } = await sharp(SOURCE).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
let left = info.width, top = info.height, right = 0, bottom = 0
for (let y = 0; y < info.height; y++) {
  for (let x = 0; x < info.width; x++) {
    if (data[(y * info.width + x) * 4 + 3] > 8) {
      if (x < left) left = x
      if (x > right) right = x
      if (y < top) top = y
      if (y > bottom) bottom = y
    }
  }
}
const box = {
  left: Math.max(0, left - MARGIN),
  top: Math.max(0, top - MARGIN),
  width: Math.min(info.width, right + MARGIN + 1) - Math.max(0, left - MARGIN),
  height: Math.min(info.height, bottom + MARGIN + 1) - Math.max(0, top - MARGIN),
}

const cropped = await sharp(SOURCE).extract(box).png().toBuffer()
const wordmark = await sharp(cropped)
  .resize({ width: 1600, kernel: 'lanczos3' })
  .png({ compressionLevel: 9, palette: false })
  .toFile(path.join(BRAND, 'lapfire-wordmark.png'))
console.log(`wordmark   ${wordmark.width}x${wordmark.height}  ${(wordmark.size / 1024).toFixed(0)} KB`)

const W = 1200, H = 630
const photo = await sharp(path.join(ROOT, 'public', 'media', 'hero', 'hero.png'))
  .resize({ width: W, height: H, fit: 'cover', position: 'centre' })
  .composite([{ input: { create: { width: W, height: H, channels: 4, background: { r: 9, g: 9, b: 9, alpha: 0.55 } } } }])
  .png()
  .toBuffer()
const mark = await sharp(cropped).resize({ width: 760, kernel: 'lanczos3' }).png().toBuffer()
const social = await sharp(photo)
  .composite([{ input: mark, gravity: 'centre' }])
  .jpeg({ quality: 86, mozjpeg: true })
  .toFile(path.join(OG, 'lapfire-og.jpg'))
console.log(`social     ${social.width}x${social.height}  ${(social.size / 1024).toFixed(0)} KB`)
