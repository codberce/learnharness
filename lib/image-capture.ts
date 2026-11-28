/**
 * Shared client-side photo/image normalization (Paper-first, phone-fast).
 *
 * Downscales large phone camera photos cleanly to <= 1600px JPEG so uploading
 * handwritten proofs, problem sets, or multiple work pages stays fast over
 * mobile networks and keeps session transcripts compact.
 */

export interface CapturedImage {
	type: "image";
	data: string;
	mimeType: string;
}

export const MAX_CAPTURE_SIDE = 1600;
export const MAX_CAPTURED_IMAGES = 20;

function isLikelyImageFile(file: File): boolean {
	if (file.type && file.type.startsWith("image/")) return true;
	// Mobile WebView camera captures (e.g. content://...capture.jpg) can arrive with an empty or generic MIME type.
	if (!file.type || file.type === "application/octet-stream") {
		return file.name === "" || /\.(?:jpe?g|png|webp|gif|heic|heif|bmp|avif)$/i.test(file.name);
	}
	return false;
}

export async function normalizeImageFile(file: File): Promise<CapturedImage | null> {
	if (!isLikelyImageFile(file)) return null;
	if (typeof createImageBitmap === "function" && typeof document !== "undefined") {
		try {
			const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
			try {
				const scale = Math.min(1, MAX_CAPTURE_SIDE / Math.max(bitmap.width, bitmap.height));
				const canvas = document.createElement("canvas");
				canvas.width = Math.max(1, Math.round(bitmap.width * scale));
				canvas.height = Math.max(1, Math.round(bitmap.height * scale));
				const ctx = canvas.getContext("2d");
				if (ctx) {
					ctx.fillStyle = "white";
					ctx.fillRect(0, 0, canvas.width, canvas.height);
					ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
					let dataUrl = canvas.toDataURL("image/jpeg", 0.82);
					if (dataUrl.length > 1_800_000) dataUrl = canvas.toDataURL("image/jpeg", 0.68);
					const comma = dataUrl.indexOf(",");
					if (comma > 0) return { type: "image", data: dataUrl.slice(comma + 1), mimeType: "image/jpeg" };
				}
			} finally {
				bitmap.close();
			}
		} catch {
			// Fall back to FileReader below if bitmap decode is unavailable.
		}
	}
	return new Promise((resolve) => {
		const reader = new FileReader();
		reader.onload = () => {
			const dataUrl = typeof reader.result === "string" ? reader.result : "";
			const comma = dataUrl.indexOf(",");
			if (comma < 0) {
				resolve(null);
				return;
			}
			const mime = file.type && file.type.startsWith("image/") ? file.type : "image/jpeg";
			resolve({ type: "image", data: dataUrl.slice(comma + 1), mimeType: mime });
		};
		reader.onerror = () => resolve(null);
		reader.readAsDataURL(file);
	});
}

export async function normalizeImageFiles(
	fileList: FileList | readonly File[] | null,
	existingCount = 0,
	maxTotal = MAX_CAPTURED_IMAGES,
): Promise<CapturedImage[]> {
	if (!fileList || fileList.length === 0) return [];
	const remaining = Math.max(0, maxTotal - existingCount);
	const picked = Array.from(fileList).slice(0, remaining);
	const out: CapturedImage[] = [];
	for (const file of picked) {
		const normalized = await normalizeImageFile(file);
		if (normalized) out.push(normalized);
	}
	return out;
}
