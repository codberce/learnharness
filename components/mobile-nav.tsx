"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { LayersIcon, LayoutDashboardIcon, MessageSquarePlusIcon, WaypointsIcon } from "lucide-react";

/**
 * Compact mobile-only bottom navigation bar (md:hidden) so phone/PWA users
 * have one-tap access to Knowledge Graph, Study Dashboard, Flashcards, and
 * New Session without opening the desktop sidebar. Completely hidden on
 * desktop viewports (>= 768px) to preserve desktop chrome untouched.
 */
export function MobileNav() {
	const pathname = usePathname();
	const router = useRouter();

	const switchHomeView = (view: "graph" | "dashboard") => {
		if (pathname === "/") {
			window.dispatchEvent(new CustomEvent("lh:home-view", { detail: view }));
		} else {
			router.push(view === "dashboard" ? "/?view=dashboard" : "/");
		}
	};

	const isHome = pathname === "/";
	const isFlashcards = pathname.startsWith("/plugins/flashcards");

	return (
		<nav
			aria-label="Mobile navigation"
			data-testid="mobile-nav"
			className="fixed inset-x-0 bottom-0 z-40 flex items-center justify-around border-t border-border/60 bg-background/90 px-2 pb-[max(env(safe-area-inset-bottom),0.375rem)] pt-1.5 backdrop-blur-md md:hidden"
		>
			<button
				type="button"
				onClick={() => switchHomeView("graph")}
				className={`flex flex-col items-center gap-0.5 rounded-lg px-3 py-1 text-[10px] font-medium transition-colors ${
					isHome ? "text-foreground" : "text-muted-foreground hover:text-foreground"
				}`}
			>
				<WaypointsIcon className="size-4" />
				<span>Graph</span>
			</button>
			<button
				type="button"
				onClick={() => switchHomeView("dashboard")}
				className="flex flex-col items-center gap-0.5 rounded-lg px-3 py-1 text-[10px] font-medium text-muted-foreground transition-colors hover:text-foreground"
			>
				<LayoutDashboardIcon className="size-4" />
				<span>Dashboard</span>
			</button>
			<Link
				href="/plugins/flashcards/library"
				className={`flex flex-col items-center gap-0.5 rounded-lg px-3 py-1 text-[10px] font-medium transition-colors ${
					isFlashcards ? "text-foreground" : "text-muted-foreground hover:text-foreground"
				}`}
			>
				<LayersIcon className="size-4" />
				<span>Flashcards</span>
			</Link>
			<button
				type="button"
				onClick={() => {
					if (pathname !== "/") router.push("/");
					else window.dispatchEvent(new CustomEvent("lh:home-view", { detail: "graph" }));
				}}
				className="flex flex-col items-center gap-0.5 rounded-lg px-3 py-1 text-[10px] font-medium text-muted-foreground transition-colors hover:text-foreground"
			>
				<MessageSquarePlusIcon className="size-4" />
				<span>Study</span>
			</button>
		</nav>
	);
}
