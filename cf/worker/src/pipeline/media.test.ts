import { expect, it } from "vitest";
import { decodeMedia } from "./media";

it("decodes binary media across base64 block boundaries without trailing padding bytes", () => {
  for (const suffix of ["", "\xff", "\x00\x80"]) {
    const data = "a".repeat(49152) + suffix;
    const decoded = decodeMedia(btoa(data));
    expect(decoded.length).toBe(data.length);
    expect(Array.from(decoded.slice(49151))).toEqual(Array.from("a" + suffix, c => c.charCodeAt(0)));
  }
});
