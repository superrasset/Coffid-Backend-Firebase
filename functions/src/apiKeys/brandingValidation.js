/**
 * Validation rules for client branding (logo + primary color) attached to an API key.
 * Pure functions, no Firebase dependency, so they can be tested locally.
 */

const LOGO_MAX_BYTES = 1024 * 1024; // 1 MB
const LOGO_MIN_SIDE_PX = 200;
const LOGO_MAX_SIDE_PX = 2000;
// Contrast against the white page background (WCAG 2.2 non-text UI: 3:1)
const MIN_CONTRAST_ON_WHITE = 3;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Reads width/height from a PNG buffer (IHDR chunk).
 * @param {Buffer} buf
 * @returns {{width: number, height: number} | null}
 */
function readPngSize(buf) {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/**
 * Reads width/height from a JPEG buffer (first SOFn marker).
 * @param {Buffer} buf
 * @returns {{width: number, height: number} | null}
 */
function readJpegSize(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) return null;
    const marker = buf[offset + 1];
    // Fill bytes / standalone markers without length
    if (marker === 0xff) { offset += 1; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const segmentLength = buf.readUInt16BE(offset + 2);
    if (segmentLength < 2) return null;
    // SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC)
    const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isSof) {
      if (offset + 9 > buf.length) return null;
      return { height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7) };
    }
    offset += 2 + segmentLength;
  }
  return null;
}

/**
 * Validates a base64 logo. The type is detected from the file content, not from a
 * declared extension or MIME type.
 * @param {string} base64 - raw base64 or data URL
 * @returns {{ok: true, buffer: Buffer, contentType: string, extension: string,
 *   width: number, height: number} | {ok: false, error: string}}
 */
function validateLogo(base64) {
  if (typeof base64 !== 'string' || base64.length === 0) {
    return { ok: false, error: 'Logo manquant' };
  }
  const raw = base64.replace(/^data:[^;]+;base64,/, '');
  // Reject early before decoding something huge
  if (raw.length > Math.ceil(LOGO_MAX_BYTES / 3) * 4 + 4) {
    return { ok: false, error: 'Le logo doit faire moins de 1 Mo' };
  }
  const buffer = Buffer.from(raw, 'base64');
  if (buffer.length === 0) {
    return { ok: false, error: 'Logo illisible' };
  }
  if (buffer.length > LOGO_MAX_BYTES) {
    return { ok: false, error: 'Le logo doit faire moins de 1 Mo' };
  }

  let size = readPngSize(buffer);
  let contentType = 'image/png';
  let extension = 'png';
  if (!size) {
    size = readJpegSize(buffer);
    contentType = 'image/jpeg';
    extension = 'jpg';
  }
  if (!size) {
    return { ok: false, error: 'Le logo doit être une image PNG ou JPEG' };
  }

  const { width, height } = size;
  if (width < LOGO_MIN_SIDE_PX || height < LOGO_MIN_SIDE_PX) {
    return {
      ok: false,
      error: `Le logo doit faire au moins ${LOGO_MIN_SIDE_PX} × ${LOGO_MIN_SIDE_PX} px (reçu ${width} × ${height})`,
    };
  }
  if (width > LOGO_MAX_SIDE_PX || height > LOGO_MAX_SIDE_PX) {
    return {
      ok: false,
      error: `Le logo doit faire au plus ${LOGO_MAX_SIDE_PX} × ${LOGO_MAX_SIDE_PX} px (reçu ${width} × ${height})`,
    };
  }

  return { ok: true, buffer, contentType, extension, width, height };
}

function relativeLuminance(hex) {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Validates a primary color as #RRGGBB and checks it stays visible on white.
 * @param {string} color
 * @returns {{ok: true, color: string} | {ok: false, error: string}}
 */
function validatePrimaryColor(color) {
  if (typeof color !== 'string') {
    return { ok: false, error: 'Couleur manquante' };
  }
  const normalized = color.trim().toUpperCase();
  if (!/^#[0-9A-F]{6}$/.test(normalized)) {
    return { ok: false, error: 'La couleur doit être au format hexadécimal #RRGGBB' };
  }
  const contrast = 1.05 / (relativeLuminance(normalized) + 0.05);
  if (contrast < MIN_CONTRAST_ON_WHITE) {
    return {
      ok: false,
      error: 'Cette couleur est trop claire : les boutons seraient peu lisibles sur fond blanc',
    };
  }
  return { ok: true, color: normalized };
}

module.exports = {
  LOGO_MAX_BYTES,
  LOGO_MIN_SIDE_PX,
  LOGO_MAX_SIDE_PX,
  validateLogo,
  validatePrimaryColor,
};
