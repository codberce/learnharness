"use client";

import type { ComponentProps } from "react";

/** The core and controlled plugin pickers share the very same trigger renderer. */
export function ModelPickerPill({ children, ...props }: ComponentProps<"button">) {
	return <button type="button" {...props}
		className="flex max-w-full shrink-0 items-center gap-1 rounded-full border bg-card/85 px-1.5 sm:px-2.5 py-0.5 sm:py-1 font-ui text-xs whitespace-nowrap shadow-lg backdrop-blur transition-colors hover:border-border hover:bg-muted">
		<span className="max-w-[6.5rem] sm:max-w-[14rem] truncate text-card-foreground">{children}</span>
		<span aria-hidden className="shrink-0 text-xs text-muted-foreground">▾</span>
	</button>;
}
