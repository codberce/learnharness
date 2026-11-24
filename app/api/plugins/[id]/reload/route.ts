import { getPluginHost, isPluginHostError } from "@/src/server";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	try {
		const host = await getPluginHost();
		await host.reload(id);
		return Response.json({ ok: true, id });
	} catch (err) {
		if (isPluginHostError(err)) {
			return Response.json({ error: err.message }, { status: err.status });
		}
		return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
	}
}
