"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayersIcon, MessageSquarePlusIcon, WaypointsIcon } from "lucide-react";

/**
 * Quiet mobile-only bottom navigation bar (md:hidden) with just the three
 * core destinations: Graph, Flashcards, and New Session.
 */
export function MobileNav() {
	const pathname = usePathname();
	const isGraph = pathname === "/";
	const isFlashcards = pathname.startsWith("/plugins/flashcards");
	const isChat = pathname.startsWith("/chat");

	const itemClass = (active: boolean) =>
		`flex min-h-11 min-w-[5rem] flex-col items-center justify-center gap-0.5 rounded-lg px-3 py-1 text-[10px] font-medium select-none transition-colors ${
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
			<Link
				href="/"
				aria-current={isGraph ? "page" : undefined}
				className={itemClass(isGraph)}
			>
				<WaypointsIcon className="size-4" />
				<span>Graph</span>
			</Link>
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
				<span>New</span>
			</Link>
		</nav>
	);
}
