import * as zlib from "node:zlib";
import type { HexString } from "../types";

/** @internal `anvil_dumpState` hex (gzip or plain JSON) → JSON bytes for `--load-state`. */
export function decodeStateDump(state: HexString): Buffer {
  const bytes = Buffer.from(state.slice(2), "hex");
  return bytes[0] === 0x1f && bytes[1] === 0x8b
    ? zlib.gunzipSync(bytes)
    : bytes;
}
