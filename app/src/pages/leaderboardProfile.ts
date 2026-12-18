import { leaderboardText } from "../i18n/zh-CN/leaderboard";
import type { IdentityIconName } from "@/lib/labels";
import type { Leaderboard, LeaderboardProfile, LeaderboardToolKey, LeaderboardToolTokens } from "@/lib/types";

export interface LeaderboardToolColumn {
  key: LeaderboardToolKey;
  label: string;
  icon: IdentityIconName;
  color: string;
  width: number;
  exactWidth: number;
}

export const LEADERBOARD_TOOLS: readonly LeaderboardToolColumn[] = [
  { key: "claude", label: "Claude Code", icon: "claude", color: "#D97757", width: 124, exactWidth: 138 },
  { key: "codex", label: "Codex", icon: "openai", color: "#4F6BED", width: 104, exactWidth: 122 },
  { key: "antigravity", label: "Antigravity", icon: "antigravity", color: "#CA8A04", width: 118, exactWidth: 132 },
  { key: "dsh", label: "DSH", icon: "deepseek", color: "#8B5CF6", width: 98, exactWidth: 118 },
  { key: "zcode", label: "ZCode", icon: "zcode", color: "#2F9BD8", width: 102, exactWidth: 120 },
  { key: "qoder", label: "Qoder", icon: "qoder", color: "#14A38B", width: 102, exactWidth: 120 },
  { key: "opencode", label: "OpenCode", icon: "opencode", color: "#4D7C0F", width: 116, exactWidth: 130 },
  { key: "cursor", label: "Cursor", icon: "cursor", color: "#5E6B7A", width: 102, exactWidth: 120 },
  { key: "other", get label() { return leaderboardText().toolOther; }, icon: "circle", color: "#9CA3AF", width: 108, exactWidth: 126 },
];

export function sumToolTokens(tokens: LeaderboardToolTokens): number {
  let sum = 0;
  for (const tool of LEADERBOARD_TOOLS) sum += tokens[tool.key];
  return sum;
}

export const MAX_DISPLAY_NAME_LENGTH = 24;
export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
export const AVATAR_SIZE = 64;
export const MAX_AVATAR_DATA_URL_LENGTH = 12288;

const JPEG_DATA_URL_PREFIX = "data:image/jpeg;base64,";
const ALLOWED_AVATAR_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const JPEG_QUALITIES = [0.86, 0.78, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2];

// Reject ASCII '@', fullwidth commercial at (U+FF20) and small commercial at (U+FE6B).
const FORBIDDEN_AT_PATTERN = /[@\uFF20\uFE6B]/;
// Reject C0/DEL/C1 control characters, Unicode line/paragraph separators, and Bidi controls.
const FORBIDDEN_CONTROL_OR_BIDI_PATTERN = /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028-\u202E\u2066-\u206F]/;
const BASE64_BODY_PATTERN = /^[A-Za-z0-9+/=]+$/;

export type DisplayNameErrorReason = "empty" | "tooLong" | "emailOrAt" | "invalidChars";

export type DisplayNameValidation =
  | { ok: true; value: string }
  | { ok: false; reason: DisplayNameErrorReason };

export type AvatarErrorReason = "unsupportedType" | "tooLarge" | "decodeFailed" | "tooComplex";

export class AvatarProcessError extends Error {
  constructor(public readonly reason: AvatarErrorReason) {
    super(reason);
    this.name = "AvatarProcessError";
  }
}

export type PendingMembershipTarget =
  | { joined: false }
  | { joined: true; mode: "keep"; profile: LeaderboardProfile | null; shareTools: boolean }
  | { joined: true; mode: "anonymous"; shareTools?: boolean }
  | { joined: true; mode: "public"; profile: LeaderboardProfile; shareTools?: boolean };

export function countUnicodeChars(value: string): number {
  return Array.from(value).length;
}

export function validateCustomDisplayName(raw: string): DisplayNameValidation {
  const value = raw.trim();
  if (value.length === 0) return { ok: false, reason: "empty" };
  if (countUnicodeChars(value) > MAX_DISPLAY_NAME_LENGTH) return { ok: false, reason: "tooLong" };
  if (FORBIDDEN_AT_PATTERN.test(value)) return { ok: false, reason: "emailOrAt" };
  if (FORBIDDEN_CONTROL_OR_BIDI_PATTERN.test(raw)) return { ok: false, reason: "invalidChars" };
  return { ok: true, value };
}

export function isSafeInlineJpeg(value: string | null | undefined): value is string {
  if (typeof value !== "string" || value.length > MAX_AVATAR_DATA_URL_LENGTH || !value.startsWith(JPEG_DATA_URL_PREFIX)) return false;
  const body = value.slice(JPEG_DATA_URL_PREFIX.length);
  return body.length > 0 && BASE64_BODY_PATTERN.test(body);
}

export function avatarMonogram(displayName: string): string {
  const trimmed = displayName.trim();
  if (!trimmed) return "";
  const first = Array.from(trimmed)[0] ?? "";
  return /^[a-z]$/.test(first) ? first.toUpperCase() : first;
}

export function detectImageFormat(bytes: Uint8Array): "png" | "jpeg" | "webp" | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "webp";
  }
  return null;
}

// The desktop CSP permits data: images, but blocks blob: and remote URLs.
function loadImage(img: HTMLImageElement, file: Blob): Promise<void> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const fail = () => reject(new AvatarProcessError("decodeFailed"));
    img.onload = () => resolve();
    img.onerror = fail;
    reader.onerror = reader.onabort = fail;
    reader.onload = () => {
      if (typeof reader.result === "string") img.src = reader.result;
      else fail();
    };
    reader.readAsDataURL(file);
  });
}

function encodeJpegUnderLimit(canvas: HTMLCanvasElement): string | null {
  for (const quality of JPEG_QUALITIES) {
    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    if (isSafeInlineJpeg(dataUrl) && dataUrl.length <= MAX_AVATAR_DATA_URL_LENGTH) {
      return dataUrl;
    }
  }
  return null;
}

export async function processAvatarFile(file: File): Promise<string> {
  if (file.size > MAX_AVATAR_BYTES) {
    throw new AvatarProcessError("tooLarge");
  }
  if (file.size <= 0) {
    throw new AvatarProcessError("unsupportedType");
  }
  const declaredType = file.type.trim().toLowerCase();
  if (declaredType && !ALLOWED_AVATAR_MIME_TYPES.has(declaredType)) {
    throw new AvatarProcessError("unsupportedType");
  }

  let headerBytes: Uint8Array;
  try {
    headerBytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  } catch {
    throw new AvatarProcessError("decodeFailed");
  }
  const format = detectImageFormat(headerBytes);
  if (!format) {
    throw new AvatarProcessError("unsupportedType");
  }

  let img: HTMLImageElement | null = null;
  let canvas: HTMLCanvasElement | null = null;
  try {
    img = new Image();
    img.decoding = "async";
    await loadImage(img, file.slice(0, file.size, "image/" + format));

    const width = img.naturalWidth;
    const height = img.naturalHeight;
    if (width <= 0 || height <= 0) {
      throw new AvatarProcessError("decodeFailed");
    }

    const side = Math.min(width, height);
    const sx = (width - side) / 2;
    const sy = (height - side) / 2;

    canvas = document.createElement("canvas");
    canvas.width = AVATAR_SIZE;
    canvas.height = AVATAR_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new AvatarProcessError("decodeFailed");
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, AVATAR_SIZE, AVATAR_SIZE);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, sx, sy, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE);

    const dataUrl = encodeJpegUnderLimit(canvas);
    if (!dataUrl) {
      throw new AvatarProcessError("tooComplex");
    }
    return dataUrl;
  } finally {
    if (img) {
      img.onload = null;
      img.onerror = null;
      img.removeAttribute("src");
    }
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}

export function boardProfileOf(board: Leaderboard): LeaderboardProfile | null {
  return board.profile ?? board.me?.profile ?? null;
}

export function profilesEqual(
  a: LeaderboardProfile | null | undefined,
  b: LeaderboardProfile | null | undefined,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.publicId === b.publicId &&
    a.provider === b.provider &&
    a.displayName === b.displayName &&
    (a.avatar ?? null) === (b.avatar ?? null)
  );
}

export function pendingChangeNotice(board: Leaderboard, target: PendingMembershipTarget): "unconfirmed" | "notApplied" | "checkAvatar" | null {
  if (!target.joined) return board.joined ? "notApplied" : null;
  if (!board.joined) return "notApplied";
  if (target.shareTools !== undefined && board.shareTools !== target.shareTools) {
    // A legacy response does not say whether the user's sharing choice was saved.
    return board.shareTools === undefined ? "unconfirmed" : "notApplied";
  }
  const actual = boardProfileOf(board);
  if (target.mode === "keep") return profilesEqual(actual, target.profile) ? null : "notApplied";
  if (target.mode === "anonymous") return actual === null ? null : "notApplied";
  if (profilesEqual(actual, target.profile)) return null;
  // The server re-encodes custom JPEGs. A different byte string alone does
  // not tell us whether a write went through when its reply was lost.
  if (actual?.provider === "custom" && actual.avatar && target.profile.avatar &&
      profilesEqual(actual, { ...target.profile, avatar: actual.avatar })) return "checkAvatar";
  return "notApplied";
}
