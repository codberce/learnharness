import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { PATHS } from "../../config.ts";

/** Per-file ceiling for browser/mobile remote uploads saved onto the host PC. */
export const MAX_UPLOADED_ATTACHMENT_BYTES = 32 * 1024 * 1024;

function sanitizeUploadName(raw: string): string {
	const base = path.basename(raw || "file")
		.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029/\\:]/g, "_")
		.trim()
		.replace(/^\.+/, "");
	const clipped = base.slice(0, 180);
	return clipped || "attachment";
}

/**
 * Persists a file uploaded from a browser or mobile-remote client into a
 * private content-addressed folder under `PATHS.data/uploads/` and returns its
 * real local path so LearnHarness's native file-path chips and agent tools
 * (`read`, `pdf_read`, `view_image`) work identically to desktop attachments.
 */
export async function saveUploadedAttachment(filename: string, bytes: Uint8Array): Promise<string> {
	if (bytes.byteLength === 0) {
		throw new Error("Empty file cannot be uploaded.");
	}
	if (bytes.byteLength > MAX_UPLOADED_ATTACHMENT_BYTES) {
		throw new Error("Each uploaded file can be up to 32 MB.");
	}
	const safeName = sanitizeUploadName(filename);
	const digest = crypto.createHash("sha256").update(bytes).digest("hex");
	const dir = path.join(/* turbopackIgnore: true */ PATHS.data, "uploads", digest);
	const target = path.join(dir, safeName);
	await fs.mkdir(dir, { recursive: true, mode: 0o700 });
	const temp = path.join(dir, `.${crypto.randomUUID()}.tmp`);
	try {
		await fs.writeFile(temp, bytes, { mode: 0o600, flag: "wx" });
		await fs.rename(temp, target);
	} finally {
		await fs.rm(temp, { force: true }).catch(() => {});
	}
	return target;
}
