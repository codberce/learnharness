/**
 * Content-addressed binary blob store (data/blobs/<sha256>.bin + .meta.json).
 *
 * Externalizes multi-MB base64 image payloads out of chats/<id>.json so turn
 * writes, sidebar scans, and mobile/LAN transfers stay tiny while remaining
 * 100% transparent and backward-compatible with legacy inline base64 records.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { PATHS } from "../../config.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

export interface BlobMeta {
	mimeType: string;
	width?: number;
	height?: number;
	sizeBytes: number;
}

export interface StoredBlob extends BlobMeta {
	id: string;
	data: string;
}

const SHA256_RE = /^[a-f0-9]{64}$/;

function blobPaths(blobId: string, blobsDir = PATHS.blobs): { bin: string; meta: string } {
	if (!SHA256_RE.test(blobId)) throw new Error(`Invalid blob id: ${blobId}`);
	return {
		bin: path.join(/* turbopackIgnore: true */ blobsDir, `${blobId}.bin`),
		meta: path.join(/* turbopackIgnore: true */ blobsDir, `${blobId}.meta.json`),
	};
}

export function saveBlob(
	dataBase64: string,
	mimeType: string,
	extra?: { width?: number; height?: number },
	blobsDir = PATHS.blobs,
): string {
	const buf = Buffer.from(dataBase64, "base64");
	const id = createHash("sha256").update(buf).digest("hex");
	const { bin, meta } = blobPaths(id, blobsDir);
	if (fs.existsSync(bin) && fs.existsSync(meta)) return id;
	fs.mkdirSync(blobsDir, { recursive: true });
	const tmpBin = `${bin}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmpBin, buf);
	try {
		fs.renameSync(tmpBin, bin);
	} catch {
		try {
			fs.copyFileSync(tmpBin, bin);
			fs.unlinkSync(tmpBin);
		} catch {
			// Best effort cleanup
		}
	}
	const metaObj: BlobMeta = {
		mimeType,
		sizeBytes: buf.byteLength,
		...(extra?.width !== undefined ? { width: extra.width } : {}),
		...(extra?.height !== undefined ? { height: extra.height } : {}),
	};
	writeFileAtomicSync(meta, JSON.stringify(metaObj), { allowInPlaceFallback: true });
	return id;
}

export function hasBlob(blobId: string, blobsDir = PATHS.blobs): boolean {
	if (!SHA256_RE.test(blobId)) return false;
	const { bin } = blobPaths(blobId, blobsDir);
	return fs.existsSync(bin);
}

export function readBlobBuffer(blobId: string, blobsDir = PATHS.blobs): { buffer: Buffer; meta: BlobMeta } | null {
	if (!SHA256_RE.test(blobId)) return null;
	const { bin, meta } = blobPaths(blobId, blobsDir);
	try {
		const buffer = fs.readFileSync(/* turbopackIgnore: true */ bin);
		let parsed: BlobMeta = { mimeType: "application/octet-stream", sizeBytes: buffer.byteLength };
		try {
			parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ meta, "utf-8")) as BlobMeta;
		} catch {
			// Metadata missing — serve raw bytes with default mime
		}
		return { buffer, meta: parsed };
	} catch {
		return null;
	}
}

export function readBlob(blobId: string, blobsDir = PATHS.blobs): StoredBlob | null {
	const res = readBlobBuffer(blobId, blobsDir);
	if (!res) return null;
	return {
		id: blobId,
		data: res.buffer.toString("base64"),
		...res.meta,
	};
}
