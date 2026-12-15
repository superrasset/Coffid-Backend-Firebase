/**
 * Builds the logo variants served to the web app and the dashboard.
 *
 * Display frames (CSS px, max height x max width, logo kept in proportion):
 * - web app welcome / age welcome: 72 x 200
 * - web app consent:               64 x 200
 * - web app confirmation:          48 x 160
 * - dashboard key card + preview:  40 x 120
 *
 * Phones render at up to 3x, the dashboard at 2x, hence:
 * - "lg": fits in 600 x 216 (3x the largest web app frame)
 * - "sm": fits in 240 x 96  (2x the dashboard frame, also fine for small web app uses)
 *
 * Only these variants are stored: the uploaded original is never kept, so a
 * logo exists once per size, at the right size.
 */
const sharp = require('sharp');

const LOGO_VARIANTS = {
  lg: { width: 600, height: 216 },
  sm: { width: 240, height: 96 },
};

/**
 * Removes the uniform border around the logo (white or transparent padding),
 * so every client logo fills its frame the same way.
 * @param {Buffer} input
 * @returns {Promise<Buffer>}
 */
async function trimPadding(input) {
  try {
    const { data, info } = await sharp(input).trim({ threshold: 10 }).toBuffer({ resolveWithObject: true });
    // Guard against a trim that leaves almost nothing (e.g. a nearly uniform image)
    if (info.width < 16 || info.height < 16) return input;
    return data;
  } catch (err) {
    // sharp throws when the whole image is one color: keep it as is
    return input;
  }
}

/**
 * @param {Buffer} input - validated PNG or JPEG
 * @returns {Promise<Object<string, {buffer: Buffer, width: number, height: number}>>}
 */
async function buildLogoVariants(input) {
  // rotate() applies the EXIF orientation of photos taken on a phone
  const normalized = await sharp(input).rotate().toBuffer();
  const trimmed = await trimPadding(normalized);

  const variants = {};
  for (const [name, box] of Object.entries(LOGO_VARIANTS)) {
    const { data, info } = await sharp(trimmed)
      .resize({ width: box.width, height: box.height, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 90, alphaQuality: 100, effort: 5 })
      .toBuffer({ resolveWithObject: true });
    variants[name] = { buffer: data, width: info.width, height: info.height };
  }
  return variants;
}

module.exports = { LOGO_VARIANTS, buildLogoVariants };
