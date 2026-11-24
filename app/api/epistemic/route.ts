import { getEpistemicSnapshot } from "@/src/server";

export async function GET() {
	const data = getEpistemicSnapshot();
	return Response.json(data);
}
