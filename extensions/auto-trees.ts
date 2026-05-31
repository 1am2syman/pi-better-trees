/**
 * Incremental workflow extension with sprout branches.
 *
 * Adds three slash commands for long-running repo sessions:
 * - /marker:  mark the current conversation point as the baseline checkpoint
 * - /sprout:       jump to an earlier point for a fresh exploration branch
 * - /sprout clean: jump to session root without a branch summary/context handoff
 * - /end:          roll up work since /marker into a branch summary, jump back, and advance the marker
 *
 * /end modes:
 * - /end         -> use the extension's default workflow-focused summary prompt
 * - /end git     -> default summary prompt plus git commit instructions
 * - /end full    -> use pi's default branch summary prompt
 * - /end discard -> return to marker without summarizing or advancing it
 * - /end <text>  -> append custom focus instructions
 *
 * Usage:
 *   pi --extension ~/.pi/agent/extensions/auto-trees.ts
 *   (or drop in ~/.pi/agent/extensions/ for auto-discovery)
 */

import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";

// ── constants ──────────────────────────────────────────────────────

const STATE_ENTRY = "incremental-workflow-state";
const MARKER_LABEL = "marker";
const END_WIDGET = "auto-trees-end";

const DEFAULT_END_PROMPT = [
	"Treat this as a finished work increment that should become durable context for continuing the same repository session.",
	"Focus on the final accepted outcome, not dead ends or step-by-step implementation noise.",
	"Capture the concrete code or repo changes, key decisions, important constraints, and any follow-up that still matters.",
	"Mention relevant files, commands, commits, PR outcomes, or review feedback only when they change future work.",
	"Omit temporary debugging details, abandoned attempts, and incidental churn that no longer matters.",
	"Write the summary so a future agent can continue from the repo familiarization and planning context plus this completed increment.",
].join("\n");

const GIT_END_PROMPT = [
	DEFAULT_END_PROMPT,
	"Also explicitly capture the git commit that should be made for the completed changes, including a concise commit subject and any important commit-body notes.",
].join("\n");

const SPROUT_NAV_PROMPT = [
	"This is a sprout — a temporary exploration branch that will be folded back into the main session via /end.",
	"Summarize only the essential context that matters for future work: key discoveries, files inspected, patterns found, or decisions made.",
	"Omit step-by-step exploration noise, dead ends, and anything that won't change future work.",
].join("\n");

// ── types ───────────────────────────────────────────────────────────

interface MarkerState {
	version: 1;
	markerId: string;
}

type EndMode =
	| { mode: "default" }
	| { mode: "git" }
	| { mode: "full" }
	| { mode: "discard" }
	| { mode: "custom"; prompt: string };

// ── helpers ─────────────────────────────────────────────────────────

function isMarkerState(v: unknown): v is MarkerState {
	if (typeof v !== "object" || v === null) return false;
	const c = v as { version?: unknown; markerId?: unknown };
	return c.version === 1 && typeof c.markerId === "string";
}

function readMarker(ctx: ExtensionContext): string | undefined {
	let latest: string | undefined;
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type === "custom" && entry.customType === STATE_ENTRY) {
			if (isMarkerState(entry.data)) latest = entry.data.markerId;
		}
	}
	if (latest) return latest;

	// Recovery path for branches created before marker-state preservation was
	// added, or after reloads from a sprout branch that lacks local state.
	for (const entry of ctx.sessionManager.getEntries()) {
		if (ctx.sessionManager.getLabel(entry.id) === MARKER_LABEL) {
			latest = entry.id;
		}
	}
	return latest;
}

function getSemanticLeafId(ctx: ExtensionContext): string | undefined {
	let id = ctx.sessionManager.getLeafId();
	while (id) {
		const entry = ctx.sessionManager.getEntry(id);
		if (!entry) return undefined;
		if (entry.type === "custom" || entry.type === "label") {
			id = entry.parentId;
			continue;
		}
		return id;
	}
	return undefined;
}

function parseEndMode(args: string): EndMode {
	const t = args.trim();
	if (!t) return { mode: "default" };
	if (t.toLowerCase() === "git") return { mode: "git" };
	if (t.toLowerCase() === "full") return { mode: "full" };
	if (["discard", "drop", "none"].includes(t.toLowerCase())) {
		return { mode: "discard" };
	}
	return { mode: "custom", prompt: t };
}

function endNavOpts(mode: Exclude<EndMode, { mode: "discard" }>) {
	switch (mode.mode) {
		case "full":
			return { summarize: true } as const;
		case "git":
			return {
				summarize: true,
				customInstructions: GIT_END_PROMPT,
				replaceInstructions: false,
			} as const;
		case "custom":
			return {
				summarize: true,
				customInstructions: mode.prompt,
				replaceInstructions: false,
			} as const;
		case "default":
			return {
				summarize: true,
				customInstructions: DEFAULT_END_PROMPT,
				replaceInstructions: false,
			} as const;
	}
}

function previewText(entry: any): string {
	// Entry is a SessionMessageEntry: { type: "message", message: { role, content } }
	const raw = entry.message?.content;
	if (typeof raw === "string") return raw.slice(0, 100);
	if (Array.isArray(raw)) {
		const text = raw
			.filter((p: any) => p?.type === "text")
			.map((p: any) => p.text)
			.join(" ");
		return text.slice(0, 100);
	}
	return "(no preview)";
}

// ── extension ──────────────────────────────────────────────────────

export default function (pi: ExtensionAPI) {
	let markerId: string | undefined;

	const refreshMarker = (ctx: ExtensionContext) => {
		markerId = readMarker(ctx);
	};

	const applyMarker = (
		ctx: ExtensionContext,
		id: string,
		msg: string,
	): void => {
		const prev = markerId;
		if (
			prev &&
			prev !== id &&
			ctx.sessionManager.getLabel(prev) === MARKER_LABEL
		) {
			pi.setLabel(prev, undefined);
		}

		let note = "";
		const existing = ctx.sessionManager.getLabel(id);
		if (existing === undefined || existing === MARKER_LABEL) {
			pi.setLabel(id, MARKER_LABEL);
		} else {
			note = ` Existing label "${existing}" kept.`;
		}

		pi.appendEntry(STATE_ENTRY, { version: 1, markerId: id } satisfies MarkerState);
		markerId = id;
		ctx.ui.notify(`${msg}${note}`, "info");
	};

	// ── events ───────────────────────────────────────────────────

	pi.on("session_start", async (_e, ctx) => refreshMarker(ctx));
	pi.on("session_tree", async (_e, ctx) => refreshMarker(ctx));

	// ── /marker ─────────────────────────────────────────────────

	pi.registerCommand("marker", {
		description: "Mark the current conversation point as the incremental workflow checkpoint",
		handler: async (_args, ctx) => {
			await ctx.waitForIdle();

			const targetId = getSemanticLeafId(ctx);
			if (!targetId) {
				ctx.ui.notify("No conversation point to mark yet", "warning");
				return;
			}
			if (markerId === targetId) {
				ctx.ui.notify("Marker already points here", "info");
				return;
			}

			applyMarker(ctx, targetId, "Marker set");
		},
	});

	// ── /sprout ───────────────────────────────────────────────────

	pi.registerCommand("sprout", {
		description:
			"Jump to an earlier point for a fresh exploration branch; /end folds it back to the marker",
		getArgumentCompletions: (prefix: string) => {
			const tokens = ["root", "clean", "root clean"];
			const filtered = tokens.filter((t) => t.startsWith(prefix));
			return filtered.length > 0
				? filtered.map((t) => ({ value: t, label: t }))
				: null;
		},
		handler: async (args, ctx) => {
			await ctx.waitForIdle();

			if (!markerId) {
				ctx.ui.notify("No marker set. Run /marker first", "warning");
				return;
			}
			if (!ctx.sessionManager.getEntry(markerId)) {
				ctx.ui.notify(
					"Stored marker no longer exists. Run /marker again",
					"warning",
				);
				return;
			}

			const trimmed = args.trim().toLowerCase();
			const cleanSprout = ["clean", "fresh", "root clean", "clean root"].includes(trimmed);
			const rootSprout = trimmed === "root" || cleanSprout;

			// ── pick target entry ──────────────────────────────────

			let targetId: string | undefined;

			if (rootSprout) {
				// Jump to session root for maximum freshness. In clean mode, do not
				// inject a navigation summary/context handoff into the new branch.
				const entries = ctx.sessionManager.getEntries();
				if (entries.length === 0) {
					ctx.ui.notify("No entries in session", "warning");
					return;
				}
				targetId = entries[0].id;
			} else {
				// Interactive picker — show user messages before the marker
				const entries = ctx.sessionManager.getEntries();
				const rootEntry = entries[0];

				// Collect branch entries and find the marker's position
				// to only show entries that are "before" or "above" the marker
				const userEntries = entries.filter(
					(e: any) => e.type === "message" && e.message?.role === "user" && e.id !== markerId,
				);

				const options: string[] = [];

				// Build a mapping from label -> entry ID, and a plain string array for select
				const idMap = new Map<string, string>(); // label -> id

				// Session root option
				if (rootEntry) {
					const label = `🌱 Session root (fresh start, minimal context)`;
					idMap.set(label, rootEntry.id);
					options.push(label);
				}

				// Earlier user messages
				for (const entry of userEntries) {
					const preview = previewText(entry);
					const label = `${preview}${preview.length >= 100 ? "…" : ""}`;
					idMap.set(label, entry.id);
					options.push(label);
				}

				if (options.length === 0) {
					ctx.ui.notify("No earlier point to sprout from", "warning");
					return;
				}

				const choice = await ctx.ui.select(
					"Sprout from which point?",
					options,
				);
				if (!choice) {
					ctx.ui.notify("Sprout cancelled", "info");
					return;
				}
				targetId = idMap.get(choice)!;
			}

			// ── navigate ───────────────────────────────────────────

			// Preserve the marker across navigation. The stored marker state lives
			// on the pre-sprout branch, so session_tree refreshes during/after
			// navigateTree can otherwise make /end think there is no marker.
			const preservedMarkerId = markerId;

			ctx.ui.setWorkingMessage(ctx.ui.theme.fg("dim", "Sprouting…"));

			const result = await ctx.navigateTree(
				targetId!,
				cleanSprout
					? { summarize: false }
					: {
							summarize: true,
							customInstructions: SPROUT_NAV_PROMPT,
							replaceInstructions: false,
						},
			);

			if (result.cancelled) {
				ctx.ui.notify("Sprout cancelled", "warning");
				return;
			}

			if (!ctx.sessionManager.getEntry(preservedMarkerId)) {
				ctx.ui.notify(
					"Sprouted, but the saved marker no longer exists. Run /marker again",
					"warning",
				);
				return;
			}

			// Re-attach marker state to the sprout branch without moving it.
			pi.appendEntry(STATE_ENTRY, {
				version: 1,
				markerId: preservedMarkerId,
			} satisfies MarkerState);
			markerId = preservedMarkerId;

			ctx.ui.notify(
				cleanSprout
					? "Clean sprout created. Marker still set — use /end to fold this back."
					: "Sprouted. Marker still set — use /end to fold this back.",
				"info",
			);
		},
	});

	// ── /end ─────────────────────────────────────────────────────

	pi.registerCommand("end", {
		description:
			"Roll up work since /marker into a summary and advance the marker; use /end discard to return without summarizing",
		getArgumentCompletions: (prefix: string) => {
			const tokens = ["git", "full", "discard", "drop", "none"];
			const filtered = tokens.filter((t) => t.startsWith(prefix));
			return filtered.length > 0
				? filtered.map((t) => ({ value: t, label: t }))
				: null;
		},
		handler: async (args, ctx) => {
			const clearFeedback = () => {
				if (ctx.hasUI) ctx.ui.setWidget(END_WIDGET, undefined);
				ctx.ui.setWorkingMessage();
			};

			await ctx.waitForIdle();

			if (!markerId) {
				ctx.ui.notify("No marker set. Run /marker first", "warning");
				return;
			}

			if (!ctx.sessionManager.getEntry(markerId)) {
				ctx.ui.notify(
					"Stored marker no longer exists. Run /marker again",
					"warning",
				);
				return;
			}

			const currentLeaf = getSemanticLeafId(ctx);
			if (currentLeaf === markerId) {
				ctx.ui.notify("Nothing new since the current marker", "info");
				return;
			}

			const mode = parseEndMode(args);

			if (mode.mode === "discard") {
				ctx.ui.setWorkingMessage(
					ctx.ui.theme.fg("dim", "Returning to marker without summary…"),
				);

				let result: Awaited<ReturnType<typeof ctx.navigateTree>>;
				try {
					result = await ctx.navigateTree(markerId, { summarize: false });
				} finally {
					clearFeedback();
				}

				if (result.cancelled) {
					ctx.ui.notify("/end discard cancelled", "warning");
					return;
				}

				// Keep marker state durable on the returned branch, but do not move it.
				pi.appendEntry(STATE_ENTRY, {
					version: 1,
					markerId,
				} satisfies MarkerState);

				ctx.ui.notify("Discarded sprout and returned to marker", "info");
				return;
			}

			ctx.ui.setWorkingMessage(
				ctx.ui.theme.fg("dim", "Summarizing increment…"),
			);
			if (ctx.hasUI) {
				ctx.ui.setWidget(
					END_WIDGET,
					[ctx.ui.theme.fg("dim", "Summarising back to marker...")],
					{ placement: "aboveEditor" },
				);
			}

			let result: Awaited<ReturnType<typeof ctx.navigateTree>>;
			try {
				result = await ctx.navigateTree(markerId, endNavOpts(mode));
			} finally {
				clearFeedback();
			}

			if (result.cancelled) {
				ctx.ui.notify("/end cancelled", "warning");
				return;
			}

			const nextId = getSemanticLeafId(ctx);
			if (!nextId) {
				ctx.ui.notify(
					"/end completed but no new marker point was found",
					"warning",
				);
				return;
			}

			applyMarker(ctx, nextId, "Increment summarized and marker advanced");
		},
	});
}
