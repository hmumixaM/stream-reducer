// Uint8Array.from(string, fn) materializes an iterator of individual characters.
// For audio up to 25 MiB that can exhaust a Worker isolate. Decode complete
// base64 quartets in small blocks directly into a single output buffer.
export function decodeMedia(base64: string): Uint8Array {
  const bytes = new Uint8Array(Math.floor(base64.length / 4 * 3));
  let offset = 0;
  for (let i = 0; i < base64.length; i += 65536) {
    const block = atob(base64.slice(i, i + 65536));
    for (let j = 0; j < block.length; j++) bytes[offset++] = block.charCodeAt(j);
  }
  return bytes.subarray(0, offset);
}
