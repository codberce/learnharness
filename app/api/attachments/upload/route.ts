import { FormBodyLimitError, readBoundedFormData } from "@/lib/bounded-form-data.ts";
import { MAX_UPLOADED_ATTACHMENT_BYTES, saveUploadedAttachment } from "@/src/server";

export const dynamic = "force-dynamic";

const MAX_UPLOAD_BODY_BYTES = MAX_UPLOADED_ATTACHMENT_BYTES + 2 * 1024 * 1024;

/**
 * POST /api/attachments/upload
 *
 * Accepts uploaded files from mobile remote or web browsers, stores them in a
 * private host directory, and returns their local paths so they attach as
 * standard LearnHarness file chips on Home, New Session, and active Chats.
 */
export async function POST(request: Request) {
	let form: FormData;
	try {
		form = await readBoundedFormData(request, MAX_UPLOAD_BODY_BYTES);
	} catch (err) {
		const oversized = err instanceof FormBodyLimitError;
		return Response.json(
			{ error: oversized ? "Each uploaded file can be up to 32 MB." : "Could not read upload. Try again." },
			{ status: oversized ? 413 : 400 },
		);
	}
	const files = [
		...form.getAll("file"),
		...form.getAll("files"),
	].filter((entry): entry is File => entry instanceof File);
	if (files.length === 0) {
		return Response.json({ error: "No files selected." }, { status: 400 });
	}
	const paths: string[] = [];
	const errors: string[] = [];
	for (const file of files) {
		try {
			const bytes = new Uint8Array(await file.arrayBuffer());
			const savedPath = await saveUploadedAttachment(file.name, bytes);
			paths.push(savedPath);
		} catch (err) {
			errors.push(`${file.name}: ${err instanceof Error ? err.message : "Upload failed."}`);
		}
	}
	if (paths.length === 0) {
		return Response.json({ error: errors[0] || "Could not save uploaded files." }, { status: 400 });
	}
	return Response.json({ paths, ...(errors.length > 0 ? { errors } : {}) }, { status: 201 });
}
