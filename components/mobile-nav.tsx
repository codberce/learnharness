"use client";

import { useEffect, useState } from "react";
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
	const [homeView, setHomeView] = useState<"graph" | "dashboard">("graph");

	useEffect(() => {
		try {
			const params = new URLSearchParams(window.location.search);
			setHomeView(params.get("view") === "dashboard" ? "dashboard" : "graph");
		} catch {}
		const onSwitch = (ev: Event) => {
			const detail = (ev as CustomEvent<"graph" | "dashboard">).detail;
			if (detail === "graph" || detail === "dashboard") setHomeView(detail);
		};
		window.addEventListener("lh:home-view", onSwitch);
		return () => window.removeEventListener("lh:home-view", onSwitch);
	}, [pathname]);

	const switchHomeView = (view: "graph" | "dashboard") => {
		setHomeView(view);
		if (pathname === "/") {
			window.dispatchEvent(new CustomEvent("lh:home-view", { detail: view }));
		} else {
			router.push(view === "dashboard" ? "/?view=dashboard" : "/");
		}
	};

	const isGraph = pathname === "/" && homeView === "graph";
	const isDashboard = pathname === "/" && homeView === "dashboard";
	const isFlashcards = pathname.startsWith("/plugins/flashcards");
	const isChat = pathname.startsWith("/chat");

	const itemClass = (active: boolean) =>
		`flex min-h-11 min-w-[4.25rem] flex-col items-center justify-center gap-0.5 rounded-lg px-2.5 py-1 text-[10px] font-medium select-none transition-colors ${
			active
				? "bg-accent/70 text-foreground"
				: "text-muted-foreground hover:text-foreground"
		}`;

	return (
		<nav
			aria-label="Mobile navigation"
			data-testid="mobile-nav"
			className="fixed inset-x-0 bottom-0 z-40 flex items-center justify-around border-t border-border/70 bg-background/95 px-2 pb-[max(env(safe-area-inset-bottom),0.375rem)] pt-1.5 backdrop-blur-md md:hidden"
		>
			<button
				type="button"
				aria-current={isGraph ? "page" : undefined}
				onClick={() => switchHomeView("graph")}
				className={itemClass(isGraph)}
			>
				<WaypointsIcon className="size-4" />
				<span>Graph</span>
			</button>
			<button
				type="button"
				aria-current={isDashboard ? "page" : undefined}
				onClick={() => switchHomeView("dashboard")}
				className={itemClass(isDashboard)}
			>
				<LayoutDashboardIcon className="size-4" />
				<span>Dashboard</span>
			</button>
			<Link
				href="/plugins/flashcards/library"
				aria-current={isFlashcards ? "page" : undefined}
				className={itemClass(isFlashcards)}
			>
				<LayersIcon className="size-4" />
				<span>Flashcards</span>
			</Link>
			<Link
				href="/chat/new"
				aria-current={isChat ? "page" : undefined}
				className={itemClass(isChat)}
			>
				<MessageSquarePlusIcon className="size-4" />
				<span>Study</span>
			</Link>
		</nav>
	);
}
