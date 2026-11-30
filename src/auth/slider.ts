import { createCipheriv } from "node:crypto";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { AppError, type Logger } from "../core/api.js";
import { CookieJar } from "./cookieJar.js";

const CANVAS_LENGTH = 280;
const MAX_ATTEMPTS = 5;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

export const CAS_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array;
}

interface TrackPoint {
  a: number;
  b: number;
  c: number;
}

interface CaptchaTrack {
  canvasLength: number;
  moveLength: number;
  tracks: TrackPoint[];
}

export interface SliderCaptchaOptions {
  baseUrl: URL;
  timeoutMs: number;
  fetchImpl: typeof fetch;
  logger: Logger;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Solve the slider that NJU CAS serves on the web login page.
 *
 * The implementation follows the working archive client: request a challenge,
 * locate the gap, build a human-like track, encrypt it with the last 16 bytes
 * of the small image as an AES-128 key, and verify it before submitting the
 * password. This keeps "one login" without a separate browser hand-off.
 */
export async function solveSliderCaptcha(
  jar: CookieJar,
  options: SliderCaptchaOptions,
): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      await solveOnce(jar, options);
      return;
    } catch (error) {
      lastError = error;
      options.logger.warn("CAS slider attempt failed", {
        attempt,
        maxAttempts: MAX_ATTEMPTS,
        error,
      });
      if (error instanceof AppError && error.code === "UPSTREAM_UNAVAILABLE") {
        throw error;
      }
      if (attempt < MAX_ATTEMPTS) {
        await (options.sleep ?? sleep)(250 + attempt * 150);
      }
    }
  }
  throw new AppError(
    "AUTH_REQUIRED",
    "南京大学拼图验证连续失败，请稍后重试。",
    { cause: lastError },
  );
}

async function solveOnce(
  jar: CookieJar,
  options: SliderCaptchaOptions,
): Promise<void> {
  const base = options.baseUrl.origin;

  await request(
    jar,
    options,
    `${base}/authserver/common/toSliderCaptcha.htl`,
  );
  const openResponse = await request(
    jar,
    options,
    `${base}/authserver/common/openSliderCaptcha.htl`,
  );
  const openBody = await readJson(openResponse);
  const smallRaw = decodeBase64(
    stringField(openBody, "smallImage"),
    "smallImage",
  );
  const bigRaw = decodeBase64(stringField(openBody, "bigImage"), "bigImage");
  const small = decodeImage(smallRaw, "smallImage");
  const big = decodeImage(bigRaw, "bigImage");
  const offset = locateGap(big, small);
  const track = generateTrack(
    Math.round(offset * (CANVAS_LENGTH / big.width)),
  );

  const key = smallRaw.subarray(smallRaw.length - 16);
  if (key.length !== 16) {
    throw new AppError(
      "AUTH_REQUIRED",
      "南京大学拼图验证数据不完整，请重试。",
    );
  }
  const sign = signTrack(track, key);
  const waitMs = Math.min(
    5_000,
    track.tracks.reduce((total, point) => total + point.c, 0),
  );
  await (options.sleep ?? sleep)(waitMs);

  const verifyResponse = await request(
    jar,
    options,
    `${base}/authserver/common/verifySliderCaptcha.htl`,
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: base,
        referer: `${base}/authserver/login`,
      },
      body: new URLSearchParams({ sign }).toString(),
    },
  );
  const result = await readJson(verifyResponse);
  const errorMessage =
    typeof result.errorMsg === "string" ? result.errorMsg : "";
  if (String(result.errorCode) !== "1" && errorMessage.toLowerCase() !== "success") {
    throw new AppError("AUTH_REQUIRED", "南京大学拼图验证未通过，请重试。", {
      details: { errorCode: result.errorCode },
    });
  }
}

function locateGap(big: RgbaImage, small: RgbaImage): number {
  if (small.width >= big.width || small.height > big.height) {
    throw new AppError(
      "AUTH_REQUIRED",
      "南京大学拼图尺寸异常，请重试。",
    );
  }

  const width = big.width;
  const height = big.height;
  const gray = new Float32Array(width * height);
  for (let index = 0, pixel = 0; index < gray.length; index += 1, pixel += 4) {
    gray[index] =
      big.data[pixel]! * 0.299 +
      big.data[pixel + 1]! * 0.587 +
      big.data[pixel + 2]! * 0.114;
  }

  const edge = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * width + x;
      const gx =
        gray[index - width + 1]! +
        2 * gray[index + 1]! +
        gray[index + width + 1]! -
        (gray[index - width - 1]! +
          2 * gray[index - 1]! +
          gray[index + width - 1]!);
      const gy =
        gray[index + width - 1]! +
        2 * gray[index + width]! +
        gray[index + width + 1]! -
        (gray[index - width - 1]! +
          2 * gray[index - width]! +
          gray[index - width + 1]!);
      edge[index] = Math.hypot(gx, gy);
    }
  }

  const smallWidth = small.width;
  const smallHeight = small.height;
  const boundary: Array<[number, number]> = [];
  for (let y = 1; y < smallHeight - 1; y += 1) {
    for (let x = 1; x < smallWidth - 1; x += 1) {
      const alpha = small.data[(y * smallWidth + x) * 4 + 3]!;
      if (alpha <= 128) continue;
      const left = small.data[(y * smallWidth + x - 1) * 4 + 3]!;
      const right = small.data[(y * smallWidth + x + 1) * 4 + 3]!;
      const up = small.data[((y - 1) * smallWidth + x) * 4 + 3]!;
      const down = small.data[((y + 1) * smallWidth + x) * 4 + 3]!;
      if (left <= 128 || right <= 128 || up <= 128 || down <= 128) {
        boundary.push([x, y]);
      }
    }
  }
  if (boundary.length < 40) {
    throw new AppError(
      "AUTH_REQUIRED",
      "南京大学拼图轮廓无法识别，请重试。",
    );
  }

  let bestOffset = 0;
  let bestScore = -1;
  for (let offset = 0; offset <= width - smallWidth; offset += 1) {
    let sum = 0;
    for (const [x, y] of boundary) sum += edge[y * width + x + offset]!;
    const score = sum / boundary.length;
    if (score > bestScore) {
      bestScore = score;
      bestOffset = offset;
    }
  }
  if (bestScore < 40) {
    throw new AppError(
      "AUTH_REQUIRED",
      "南京大学拼图缺口定位失败，请重试。",
    );
  }
  return bestOffset;
}

function generateTrack(offset: number): CaptchaTrack {
  if (!Number.isFinite(offset) || offset < 0) {
    throw new AppError(
      "AUTH_REQUIRED",
      "南京大学拼图轨迹生成失败，请重试。",
    );
  }
  const sampleCount = randomInt(19, 22);
  const tracks: TrackPoint[] = [];
  let previousX = 0;

  for (let index = 1; index <= sampleCount; index += 1) {
    const progress = index / sampleCount;
    let eased = progress * progress * (3 - 2 * progress);
    let x: number;
    let serializedX: number;
    if (index < sampleCount) {
      eased += Math.random() * 0.008 - 0.004;
      x = Math.min(Math.max(Math.round(offset * eased), previousX), Math.round(offset));
      serializedX = x;
    } else {
      x = Math.round(offset);
      serializedX = offset;
    }
    const interval =
      index <= 2
        ? randomInt(45, 85)
        : index === sampleCount
          ? randomInt(400, 700)
          : index >= sampleCount - 2
            ? randomInt(70, 160)
            : randomInt(28, 38);
    const vertical =
      index === sampleCount ? 0 : [-1, 0, 0, 0, 1][randomInt(0, 4)]!;
    tracks.push({ a: serializedX, b: vertical, c: interval });
    previousX = x;
  }

  return { canvasLength: CANVAS_LENGTH, moveLength: offset, tracks };
}

function signTrack(track: CaptchaTrack, key: Buffer): string {
  const plaintext = `${"a".repeat(64)}${JSON.stringify(track)}`;
  const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, "a"));
  return Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]).toString("base64");
}

async function request(
  jar: CookieJar,
  options: SliderCaptchaOptions,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("user-agent", CAS_USER_AGENT);
  headers.set("accept-language", "zh-CN,zh;q=0.9");
  const cookie = jar.headerFor(url);
  if (cookie) headers.set("cookie", cookie);

  let response: Response;
  try {
    response = await options.fetchImpl(url, {
      ...init,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  } catch (error) {
    throw new AppError(
      "UPSTREAM_UNAVAILABLE",
      "无法连接南京大学拼图验证服务。",
      { cause: error },
    );
  }
  jar.addFromResponse(response.headers, url);
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    throw new AppError(
      "UPSTREAM_UNAVAILABLE",
      "南京大学拼图验证服务暂时不可用。",
      { details: { status: response.status } },
    );
  }
  return response;
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new AppError(
      "AUTH_REQUIRED",
      "南京大学拼图验证响应异常，请重试。",
    );
  }
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > MAX_IMAGE_BYTES) {
    throw new AppError(
      "AUTH_REQUIRED",
      "南京大学拼图验证响应异常，请重试。",
    );
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new AppError(
      "AUTH_REQUIRED",
      "南京大学拼图验证响应格式异常，请重试。",
    );
  }
}

function stringField(body: Record<string, unknown>, name: string): string {
  const value = body[name];
  if (typeof value !== "string" || value.length < 32) {
    throw new AppError(
      "AUTH_REQUIRED",
      "南京大学拼图验证数据不完整，请重试。",
    );
  }
  return value;
}

function decodeBase64(value: string, name: string): Buffer {
  const comma = value.indexOf(",");
  const payload =
    value.startsWith("data:") && comma !== -1
      ? value.slice(comma + 1)
      : value;
  try {
    const buffer = Buffer.from(payload, "base64");
    if (buffer.length < 32) throw new Error("short");
    return buffer;
  } catch {
    throw new AppError(
      "AUTH_REQUIRED",
      `南京大学拼图 ${name} 数据无效，请重试。`,
    );
  }
}

function decodeImage(raw: Buffer, name: string): RgbaImage {
  try {
    if (raw[0] === 0x89 && raw[1] === 0x50) {
      // CAS appends the 16-byte signing key after IEND; pngjs rejects the tail.
      const end = raw.indexOf(Buffer.from("IEND"));
      const png = PNG.sync.read(
        raw.subarray(0, end === -1 ? raw.length : end + 8),
      );
      return { width: png.width, height: png.height, data: png.data };
    }
    const jpegImage = jpeg.decode(raw, { useTArray: true });
    return {
      width: jpegImage.width,
      height: jpegImage.height,
      data: jpegImage.data,
    };
  } catch {
    throw new AppError(
      "AUTH_REQUIRED",
      `南京大学拼图 ${name} 无法解析，请重试。`,
    );
  }
}

function randomInt(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
