import assert from "node:assert/strict";
import { createDecipheriv } from "node:crypto";
import test from "node:test";
import { PNG } from "pngjs";
import { createSilentLogger } from "../src/core/api.js";
import { CookieJar } from "../src/auth/cookieJar.js";
import { solveSliderCaptcha } from "../src/auth/slider.js";

function png(width: number, height: number, paint: (x: number, y: number) => [number, number, number, number]): Buffer {
  const image = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = paint(x, y);
      const index = (y * width + x) * 4;
      image.data[index] = r;
      image.data[index + 1] = g;
      image.data[index + 2] = b;
      image.data[index + 3] = a;
    }
  }
  return PNG.sync.write(image);
}

test("slider locates the gap, signs the track and verifies it", async () => {
  const key = Buffer.from("0123456789abcdef");
  const small = png(40, 40, (x, y) =>
    x >= 5 && x <= 35 && y >= 5 && y <= 35
      ? [220, 40, 40, 255]
      : [0, 0, 0, 0],
  );
  const big = png(280, 80, (x) => (x >= 120 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
  const smallRaw = Buffer.concat([small, key]);

  let sign: string | null = null;
  const fetchImpl: typeof fetch = async (input, init = {}) => {
    const url = new URL(input instanceof URL ? input.toString() : input);
    if (url.pathname.endsWith("/toSliderCaptcha.htl")) {
      return new Response("<div></div>", { status: 200 });
    }
    if (url.pathname.endsWith("/openSliderCaptcha.htl")) {
      return new Response(
        JSON.stringify({
          smallImage: smallRaw.toString("base64"),
          bigImage: big.toString("base64"),
        }),
        { status: 200 },
      );
    }
    if (url.pathname.endsWith("/verifySliderCaptcha.htl")) {
      const body = new URLSearchParams(String(init.body));
      sign = body.get("sign");
      return new Response(
        JSON.stringify({ errorCode: 1, errorMsg: "success" }),
        { status: 200 },
      );
    }
    throw new Error(`unexpected slider request ${url}`);
  };

  await solveSliderCaptcha(new CookieJar(), {
    baseUrl: new URL("https://authserver.nju.edu.cn"),
    timeoutMs: 1000,
    fetchImpl,
    logger: createSilentLogger(),
    sleep: async () => {},
  });

  if (sign === null) throw new Error("expected slider sign");
  const decipher = createDecipheriv(
    "aes-128-cbc",
    key,
    Buffer.alloc(16, "a"),
  );
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(sign, "base64")),
    decipher.final(),
  ]).toString("utf8");
  const track = JSON.parse(plaintext.slice(64)) as {
    canvasLength: number;
    moveLength: number;
    tracks: Array<{ a: number; b: number; c: number }>;
  };
  assert.equal(track.canvasLength, 280);
  assert.ok(track.moveLength > 0);
  assert.ok(track.tracks.length >= 19);
});
