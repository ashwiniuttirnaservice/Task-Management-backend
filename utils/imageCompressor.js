const fs = require("fs/promises");
const sharp = require("sharp");

// Resize + quality search so an image lands under maxSizeKB before it is
// sent to the AWS upload proxy. PDFs, videos, Excel, SVG etc. are NOT
// touched (function returns null and the caller uploads the original).

const DEFAULTS = {
    maxSizeKB: 100,
    skipIfUnderKB: 100,
    maxWidth: 1920,
    maxHeight: 1920,
};

const EXT_BY_FORMAT = { jpeg: "jpg", webp: "webp", png: "png" };

async function compressImage(filePath, mimeType, options = {}) {
    if (!mimeType?.startsWith("image/") || mimeType === "image/svg+xml") return null;
    // sharp can't reliably re-encode these here — upload as-is
    if (mimeType === "image/gif" || mimeType === "image/avif") return null;

    const { maxSizeKB, skipIfUnderKB, maxWidth, maxHeight } = { ...DEFAULTS, ...options };
    const maxBytes = maxSizeKB * 1024;

    const original = await fs.readFile(filePath);
    if (original.length <= skipIfUnderKB * 1024) return null;

    let format = mimeType === "image/png" ? "png" : "jpeg";
    let isLossy = format !== "png";

    const base = sharp(original).rotate();
    const metadata = await base.metadata();
    let { width, height } = fitWithinBounds(
        metadata.width || maxWidth,
        metadata.height || maxHeight,
        maxWidth,
        maxHeight
    );

    let buffer = await encodeUnderCap(base, width, height, format, isLossy, maxBytes);

    // PNG still too big -> switch to JPEG before shrinking pixels
    if (!isLossy && buffer.length > maxBytes) {
        format = "jpeg";
        isLossy = true;
        buffer = await encodeUnderCap(base, width, height, format, isLossy, maxBytes);
    }

    for (
        let pass = 0;
        pass < 20 && buffer.length > maxBytes && !(width <= 120 && height <= 120);
        pass++
    ) {
        width = Math.max(120, Math.round(width * 0.85));
        height = Math.max(120, Math.round(height * 0.85));
        buffer = await encodeUnderCap(base, width, height, format, isLossy, maxBytes);
    }

    return {
        buffer,
        mimeType: `image/${format}`,
        extension: EXT_BY_FORMAT[format],
    };
}

async function encodeUnderCap(base, width, height, format, isLossy, maxBytes) {
    const resized = base.clone().resize(width, height, { fit: "inside", withoutEnlargement: true });

    if (!isLossy) return resized.png().toBuffer();

    let best = await encodeAt(resized, format, 85);
    if (best.length <= maxBytes) return best;

    let lo = 5;
    let hi = 85;
    for (let i = 0; i < 8; i++) {
        const mid = Math.round((lo + hi) / 2);
        const attempt = await encodeAt(resized, format, mid);
        if (attempt.length > maxBytes) {
            hi = mid - 1;
        } else {
            best = attempt;
            lo = mid;
        }
    }
    return best;
}

function encodeAt(pipeline, format, quality) {
    return format === "webp"
        ? pipeline.clone().webp({ quality }).toBuffer()
        : pipeline.clone().jpeg({ quality }).toBuffer();
}

function fitWithinBounds(width, height, maxWidth, maxHeight) {
    const ratio = Math.min(1, maxWidth / width, maxHeight / height);
    return { width: Math.round(width * ratio), height: Math.round(height * ratio) };
}

module.exports = { compressImage };
