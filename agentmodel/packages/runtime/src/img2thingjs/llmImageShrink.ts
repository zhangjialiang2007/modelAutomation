import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { resolvePythonBin } from "./pythonBin";

/** Soft per-image data-URL length (~750KB JPEG payload) for gateway multimodal limits. */
export const LLM_IMAGE_MAX_DATA_URL_CHARS = 1_200_000;
/** Max long edge for vision calls (structural derive / continue / chat). */
export const LLM_IMAGE_MAX_EDGE = 1280;
export const LLM_IMAGE_JPEG_QUALITY = 72;

function pythonBin(): string {
  return resolvePythonBin();
}

function shrinkWithPillow(
  srcFull: string,
  outFull: string,
  maxEdge: number,
  quality: number,
): boolean {
  const script = `
from PIL import Image
import sys
src, out, edge, q = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
im = Image.open(src).convert("RGB")
_resample = getattr(getattr(Image, "Resampling", None), "LANCZOS", getattr(Image, "LANCZOS", 1))
im.thumbnail((edge, edge), _resample)
im.save(out, "JPEG", quality=q, optimize=True)
print(out)
`;
  try {
    fs.mkdirSync(path.dirname(outFull), { recursive: true });
    const r = spawnSync(
      pythonBin(),
      ["-c", script, srcFull, outFull, String(maxEdge), String(quality)],
      { timeout: 30_000, windowsHide: true, encoding: "utf8" },
    );
    return r.status === 0 && fs.existsSync(outFull) && fs.statSync(outFull).size > 400;
  } catch {
    return false;
  }
}

function bufferToJpegDataUrl(buf: Buffer): string {
  return `data:image/jpeg;base64,${buf.toString("base64")}`;
}

function rawFileToDataUrl(full: string): string {
  const buf = fs.readFileSync(full);
  const ext = path.extname(full).toLowerCase();
  const mime =
    ext === ".jpg" || ext === ".jpeg"
      ? "image/jpeg"
      : ext === ".webp"
        ? "image/webp"
        : "image/png";
  return `data:${mime};base64,${buf.toString("base64")}`;
}

/**
 * Load a disk image as a small JPEG data-URL suitable for multimodal LLM APIs.
 * Falls back to original (may still be large) if Pillow is unavailable.
 */
export function fileToLlmDataUrl(
  full: string,
  opts?: { maxEdge?: number; quality?: number; cacheDir?: string },
): string {
  if (!fs.existsSync(full)) {
    throw new Error(`image missing: ${full}`);
  }
  const maxEdge = opts?.maxEdge ?? LLM_IMAGE_MAX_EDGE;
  const quality = opts?.quality ?? LLM_IMAGE_JPEG_QUALITY;
  const st = fs.statSync(full);

  // Already small enough and not a huge-dimension PNG: send as-is if under soft cap
  if (st.size < 350_000) {
    const direct = rawFileToDataUrl(full);
    if (direct.length <= LLM_IMAGE_MAX_DATA_URL_CHARS) return direct;
  }

  const key = createHash("sha1")
    .update(`${full}|${st.mtimeMs}|${st.size}|${maxEdge}|${quality}`)
    .digest("hex")
    .slice(0, 16);
  const cacheDir =
    opts?.cacheDir ||
    path.join(path.dirname(full), ".thumbs");
  const outFull = path.join(cacheDir, `llm-${key}.jpg`);

  if (
    !(
      fs.existsSync(outFull) &&
      fs.statSync(outFull).size > 400 &&
      fs.statSync(outFull).mtimeMs >= st.mtimeMs
    )
  ) {
    const ok = shrinkWithPillow(full, outFull, maxEdge, quality);
    if (!ok) {
      // Last resort: original (caller may still hit gateway limits)
      return rawFileToDataUrl(full);
    }
  }

  let q = quality;
  let buf = fs.readFileSync(outFull);
  let url = bufferToJpegDataUrl(buf);
  // Further shrink if still oversized for gateway
  while (url.length > LLM_IMAGE_MAX_DATA_URL_CHARS && q > 40) {
    q -= 12;
    const tighter = path.join(cacheDir, `llm-${key}-q${q}.jpg`);
    if (!shrinkWithPillow(full, tighter, Math.max(640, Math.floor(maxEdge * 0.75)), q)) {
      break;
    }
    buf = fs.readFileSync(tighter);
    url = bufferToJpegDataUrl(buf);
  }
  return url;
}

/** Shrink a browser/chat data-URL before sending to the model. */
export function shrinkDataUrlForLlm(
  dataUrl: string,
  opts?: { maxEdge?: number; quality?: number },
): string {
  if (!dataUrl.startsWith("data:image/")) return dataUrl;
  if (dataUrl.length <= LLM_IMAGE_MAX_DATA_URL_CHARS * 0.85) return dataUrl;

  // Avoid RegExp on multi-MB strings — can throw Maximum call stack size exceeded.
  const comma = dataUrl.indexOf(",");
  if (comma < 0 || comma > 128) return dataUrl;
  const header = dataUrl.slice(0, comma);
  const b64 = dataUrl.slice(comma + 1);
  if (!b64 || b64.length < 32) return dataUrl;

  const ext =
    /jpeg|jpg/i.test(header)
      ? ".jpg"
      : /webp/i.test(header)
        ? ".webp"
        : ".png";
  const tmpDir = path.join(os.tmpdir(), "agent-llm-img");
  fs.mkdirSync(tmpDir, { recursive: true });
  const hash = createHash("sha1")
    .update(dataUrl.slice(0, Math.min(8000, dataUrl.length)))
    .digest("hex")
    .slice(0, 12);
  const src = path.join(tmpDir, `src-${hash}${ext}`);
  try {
    fs.writeFileSync(src, Buffer.from(b64, "base64"));
    return fileToLlmDataUrl(src, {
      maxEdge: opts?.maxEdge ?? LLM_IMAGE_MAX_EDGE,
      quality: opts?.quality ?? LLM_IMAGE_JPEG_QUALITY,
      cacheDir: tmpDir,
    });
  } catch {
    // Don't return multi-MB payloads — they blow up SSE/JSON and call stacks.
    return "";
  }
}

export function shrinkChatImagesForLlm(
  images: Array<{ url: string; name?: string }> | undefined,
  limit = 3,
): Array<{ url: string; name?: string }> {
  if (!images?.length) return [];
  return images
    .slice(0, limit)
    .map((im) => ({
      url: shrinkDataUrlForLlm(im.url),
      name: im.name,
    }))
    .filter((im) => im.url.startsWith("data:image/") && im.url.length > 64);
}
