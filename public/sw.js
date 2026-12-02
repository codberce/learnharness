// Minimal offline shell cache for LearnHarness Flashcards review.
// Network-first on GET requests for /plugins/flashcards/*, plugin static assets,
// and Next.js static chunks; precaches the Flashcards app shell on install so
// cold reloads work offline even after a single client-routed visit.
const CACHE_NAME = "lh-flashcards-offline-v2";
const SHELL_URL = "/plugins/flashcards/library";
const CORE_PRECACHE_URLS = [
	SHELL_URL,
	"/api/plugins",
	"/plugin-loader.js",
	"/manifest.webmanifest",
	"/api/plugins/flashcards/assets/main.js",
	"/api/plugins/flashcards/assets/styles.css",
];

function isCacheableGet(request) {
	if (request.method !== "GET") return false;
	const url = new URL(request.url);
	if (url.origin !== self.location.origin) return false;
	return (
		url.pathname.startsWith("/plugins/flashcards") ||
		url.pathname.startsWith("/api/plugins/flashcards/assets/") ||
		url.pathname === "/api/plugins" ||
		url.pathname.startsWith("/_next/static/") ||
		url.pathname === "/plugin-loader.js" ||
		url.pathname === "/manifest.webmanifest"
	);
}

async function precacheFlashcardsShell() {
	const cache = await caches.open(CACHE_NAME);
	const results = await Promise.allSettled(
		CORE_PRECACHE_URLS.map(async (url) => {
			const res = await fetch(url, { credentials: "same-origin" });
			if (res && res.ok) {
				await cache.put(url, res.clone());
				if (url === SHELL_URL) {
					const html = await res.text();
					const assets = new Set();
					const re = /(?:href|src)="(\/_next\/static\/[^"]+)"/g;
					let match;
					while ((match = re.exec(html)) !== null) {
						if (match[1]) assets.add(match[1]);
					}
					await Promise.allSettled(
						[...assets].map(async (assetUrl) => {
							const assetRes = await fetch(assetUrl, { credentials: "same-origin" });
							if (assetRes && assetRes.ok) await cache.put(assetUrl, assetRes);
						}),
					);
				}
			}
		}),
	);
	return results;
}

self.addEventListener("install", (event) => {
	event.waitUntil(precacheFlashcardsShell().catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
			.then(() => self.clients.claim()),
	);
});

self.addEventListener("fetch", (event) => {
	if (!isCacheableGet(event.request)) return;
	event.respondWith(
		fetch(event.request)
			.then((response) => {
				if (response && response.ok && response.type === "basic") {
					const clone = response.clone();
					caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {});
				}
				return response;
			})
			.catch(async () => {
				const direct = await caches.match(event.request);
				if (direct) return direct;
				const url = new URL(event.request.url);
				if (event.request.mode === "navigate" && url.pathname.startsWith("/plugins/flashcards")) {
					const shell = await caches.match(SHELL_URL);
					if (shell) return shell;
				}
				return caches.match(url.pathname);
			}),
	);
});
