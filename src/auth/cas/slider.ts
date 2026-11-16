import { createCipheriv } from 'node:crypto';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { NovaError, type Logger } from '../../core/api.js';
import { CookieJar } from './cookieJar.js';

const CANVAS_LENGTH = 280;
const MAX_ATTEMPTS = 5;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array;
}

interface SliderImages {
  small: RgbaImage;
  big: RgbaImage;
  smallRaw: Buffer;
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
  baseUrl: string;
  userAgent: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  logger?: Logger;
}

/**
 * Solve the slider that NJU CAS serves on the web login page.
 *
 * The reference implementation (nju-unified-auth 0.1.0) does exactly this:
 * request a challenge, locate the gap, build a human-like track, encrypt it
 * with the last 16 bytes of the small image as an AES-128 key, and verify it
 * before submitting the password. This keeps the convenience of "one login"
 * without asking the user to solve a puzzle in a separate browser tab.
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
      options.logger?.warn('CAS slider attempt failed', {
        attempt,
        maxAttempts: MAX_ATTEMPTS,
        error,
      });
      if (error instanceof NovaError && error.code === 'CAS_UNREACHABLE') throw error;
      if (attempt < MAX_ATTEMPTS) await sleep(250 + attempt * 150);
    }
  }
  throw new NovaError(
    'CAS_CAPTCHA_FAILED',
    'NJU CAS slider verification failed after several attempts. Try again in a moment.',
    { retryable: true, cause: lastError },
  );
}

async function solveOnce(jar: CookieJar, options: SliderCaptchaOptions): Promise<void> {
  const base = options.baseUrl.replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;

  // The init endpoint sets the challenge cookie; its HTML/JS body is not needed.
  await request(fetchImpl, jar, options, `${base}/authserver/common/toSliderCaptcha.htl`);
  const openResponse = await request(
    fetchImpl,
    jar,
    options,
    `${base}/authserver/common/openSliderCaptcha.htl`,
  );
  const openBody = await readJson(openResponse);
  const smallBase64 = stringField(openBody, 'smallImage');
  const bigBase64 = stringField(openBody, 'bigImage');

  const smallRaw = decodeBase64(smallBase64, 'smallImage');
  const bigRaw = decodeBase64(bigBase64, 'bigImage');
  const small = decodeImage(smallRaw, 'smallImage');
  const big = decodeImage(bigRaw, 'bigImage');
  const offset = locateGap(big, small);
  const track = generateTrack(offset * (CANVAS_LENGTH / big.width));

  const key = smallRaw.subarray(smallRaw.length - 16);
  if (key.length !== 16) {
    throw new NovaError('CAS_PROTOCOL_ERROR', 'CAS slider image is too short to contain a signing key.');
  }
  const sign = signTrack(track, key);
  const waitMs = Math.min(5_000, track.tracks.reduce((total, point) => total + point.c, 0));
  await sleep(waitMs);

  const verifyResponse = await request(
    fetchImpl,
    jar,
    options,
    `${base}/authserver/common/verifySliderCaptcha.htl`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: base,
        referer: `${base}/authserver/login`,
      },
      body: new URLSearchParams({ sign }).toString(),
    },
  );
  const result = await readJson(verifyResponse);
  const errorMessage = typeof result.errorMsg === 'string' ? result.errorMsg : '';
  if (errorMessage.toLowerCase() !== 'success') {
    throw new NovaError('CAS_CAPTCHA_FAILED', `CAS rejected the slider track: ${errorMessage || 'unknown error'}`, {
      retryable: true,
      details: { errorCode: result.errorCode },
    });
  }
}

function locateGap(big: RgbaImage, small: RgbaImage): number {
  if (small.width >= big.width || small.height > big.height) {
    throw new NovaError('CAS_PROTOCOL_ERROR', 'CAS slider images have unexpected dimensions.');
  }

  const width = big.width;
  const height = big.height;
  const gray = new Float32Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i += 1, p += 4) {
    gray[i] = big.data[p]! * 0.299 + big.data[p + 1]! * 0.587 + big.data[p + 2]! * 0.114;
  }

  const edge = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const gx =
        gray[i - width + 1]! +
        2 * gray[i + 1]! +
        gray[i + width + 1]! -
        (gray[i - width - 1]! + 2 * gray[i - 1]! + gray[i + width - 1]!);
      const gy =
        gray[i + width - 1]! +
        2 * gray[i + width]! +
        gray[i + width + 1]! -
        (gray[i - width - 1]! + 2 * gray[i - width]! + gray[i - width + 1]!);
      edge[i] = Math.hypot(gx, gy);
    }
  }

  const sw = small.width;
  const sh = small.height;
  const boundary: Array<[number, number]> = [];
  for (let y = 1; y < sh - 1; y += 1) {
    for (let x = 1; x < sw - 1; x += 1) {
      const alpha = small.data[(y * sw + x) * 4 + 3]!;
      if (alpha <= 128) continue;
      const left = small.data[(y * sw + x - 1) * 4 + 3]!;
      const right = small.data[(y * sw + x + 1) * 4 + 3]!;
      const up = small.data[((y - 1) * sw + x) * 4 + 3]!;
      const down = small.data[((y + 1) * sw + x) * 4 + 3]!;
      if (left <= 128 || right <= 128 || up <= 128 || down <= 128) boundary.push([x, y]);
    }
  }
  if (boundary.length < 40) {
    throw new NovaError('CAS_PROTOCOL_ERROR', 'CAS slider piece has no usable outline.');
  }

  let bestOffset = 0;
  let bestScore = -1;
  for (let offset = 0; offset <= width - sw; offset += 1) {
    let sum = 0;
    for (const [x, y] of boundary) sum += edge[y * width + x + offset]!;
    const score = sum / boundary.length;
    if (score > bestScore) {
      bestScore = score;
      bestOffset = offset;
    }
  }
  if (bestScore < 40) {
    throw new NovaError('CAS_PROTOCOL_ERROR', 'CAS slider gap could not be located reliably.', {
      retryable: true,
      details: { score: Math.round(bestScore) },
    });
  }
  return bestOffset;
}

function generateTrack(offset: number): CaptchaTrack {
  if (!Number.isFinite(offset) || offset < 0) {
    throw new NovaError('CAS_PROTOCOL_ERROR', 'CAS slider produced an invalid offset.');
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
    const vertical = index === sampleCount ? 0 : [-1, 0, 0, 0, 1][randomInt(0, 4)]!;
    tracks.push({ a: serializedX, b: vertical, c: interval });
    previousX = x;
  }

  return { canvasLength: CANVAS_LENGTH, moveLength: offset, tracks };
}

function signTrack(track: CaptchaTrack, key: Buffer): string {
  const plaintext = `${'a'.repeat(64)}${JSON.stringify(track)}`;
  const cipher = createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 'a'));
  return Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]).toString('base64');
}

async function request(
  fetchImpl: typeof fetch,
  jar: CookieJar,
  options: SliderCaptchaOptions,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('user-agent', options.userAgent);
  headers.set('accept-language', 'zh-CN,zh;q=0.9');
  const cookie = jar.headerFor(url);
  if (cookie) headers.set('cookie', cookie);

  const response = await fetchImpl(url, {
    ...init,
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(options.timeoutMs),
  });
  jar.addFromResponse(response.headers, url);
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    throw new NovaError(
      'CAS_UNREACHABLE',
      `CAS slider endpoint returned HTTP ${response.status}.`,
      { retryable: true, details: { httpStatus: response.status } },
    );
  }
  return response;
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new NovaError('CAS_PROTOCOL_ERROR', 'CAS slider response is unreasonably large.');
  }
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_IMAGE_BYTES) {
    throw new NovaError('CAS_PROTOCOL_ERROR', 'CAS slider response is unreasonably large.');
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as Record<string, unknown>;
  } catch {
    throw new NovaError('CAS_PROTOCOL_ERROR', 'CAS slider endpoint returned invalid JSON.');
  }
}

function stringField(body: Record<string, unknown>, name: string): string {
  const value = body[name];
  if (typeof value !== 'string' || value.length < 32) {
    throw new NovaError('CAS_PROTOCOL_ERROR', `CAS slider response is missing ${name}.`);
  }
  return value;
}

function decodeBase64(value: string, name: string): Buffer {
  const comma = value.indexOf(',');
  const payload = value.startsWith('data:') && comma !== -1 ? value.slice(comma + 1) : value;
  try {
    const buffer = Buffer.from(payload, 'base64');
    if (buffer.length < 32) throw new Error('short');
    return buffer;
  } catch {
    throw new NovaError('CAS_PROTOCOL_ERROR', `CAS slider ${name} is not valid base64.`);
  }
}

function decodeImage(raw: Buffer, name: string): RgbaImage {
  try {
    if (raw[0] === 0x89 && raw[1] === 0x50) {
      // NJU appends the 16-byte signing key after IEND. pngjs correctly rejects
      // that tail, so decode only the PNG chunk stream.
      const end = raw.indexOf(Buffer.from('IEND'));
      const png = PNG.sync.read(raw.subarray(0, end === -1 ? raw.length : end + 8));
      return { width: png.width, height: png.height, data: png.data };
    }
    const jpegImage = jpeg.decode(raw, { useTArray: true });
    return { width: jpegImage.width, height: jpegImage.height, data: jpegImage.data };
  } catch {
    throw new NovaError('CAS_PROTOCOL_ERROR', `CAS slider ${name} could not be decoded.`);
  }
}

function randomInt(min: number, max: number): number {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
