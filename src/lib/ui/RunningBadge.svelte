<script lang="ts">
	// IMPORTED TYPES
	import type { WaitingBlocker } from '#lib/board/rows.js';
	// IMPORTED MODULES
	import { toolLabel } from '#lib/shared/tool.js';
	import { cn } from '#lib/ui/cn.js';
	// IMPORTED DEP-COMPONENTS
	import EyeOff from '@lucide/svelte/icons/eye-off';
	import Hourglass from '@lucide/svelte/icons/hourglass';
	import PencilOff from '@lucide/svelte/icons/pencil-off';
	// IMPORTED COMPONENTS
	import ToolLogo from '#lib/ui/ToolLogo.svelte';

	// -- REQUIRED PROPS -- //

	let {
		tool,
		title,
		phase,
		staleMinutes = null,
		mockupUnread = false,
		reviewIdle = false,
		waiting = null,
		age,
		compact = false,
		block = false
	}: {
		/** The agent tool, for example Claude Code. */
		tool: string;
		/** The session title, TAB_NAME: ID. Shown on hover, never in the badge, so the badge stays on one line. */
		title?: string;
		/** A phase key makes it a phase level badge. Without one it shows the whole item as running. */
		phase?: string;
		/** Minutes the session has left finished work unrecorded. A number adds a warning label beside the running badge. */
		staleMinutes?: number | null;
		/** The plan has a mockup the build has not read to the end. True adds a warning label beside the running badge. */
		mockupUnread?: boolean;
		/** The item is in review with nothing open and the session has gone quiet: shown as idle, not as running. */
		reviewIdle?: boolean;
		/** Waiting-for-a-person blocker on this session, shown in the warning tone (D.5). */
		waiting?: WaitingBlocker | null;
		/** When the claim started and was last seen, added to the hover text. */
		age?: string;
		/** Inside a phase heading the phase is already named, so the badge shows only the tool, working. */
		compact?: boolean;
		/** Board cards: the capsule and each flag fill the card width in a stack, so the right edge stays straight. */
		block?: boolean;
	} = $props();

	// -- CONSTANTS -- //

	// The outlined accent tile of DESIGN.md: accent at about 12 percent fill and 35 percent border, so it never shouts
	const CAPSULE_LIVE =
		'border-[color-mix(in_oklab,var(--accent)_35%,transparent)] bg-accent-soft text-accent-text';
	const CAPSULE_IDLE = 'border-line bg-raised text-muted';
	// A flag is a quiet outlined chip: ink text on the raised surface, with the warning colour only on its icon
	const FLAG =
		'items-center gap-1.5 border border-line bg-raised pr-2.5 pl-2 text-badge font-medium text-ink';

	// -- REACTIVE STATES -- //

	// The product name a person reads (Claude Code), never the raw id the session sent (claude-code)
	const name = $derived(toolLabel(tool));
	const text = $derived(
		reviewIdle
			? `${name} · In review, idle`
			: phase
				? `${name} · Phase ${phase}`
				: `${name} · Running`
	);
	// The second segment of the capsule: the phase, or what the session is doing when the phase is already named
	const segment = $derived(
		reviewIdle
			? compact
				? 'idle'
				: 'In review, idle'
			: compact
				? 'working'
				: phase
					? `Phase ${phase}`
					: 'Running'
	);
	// The flag chip: inline and round in a row, a full-width rounded strip in a card stack
	const flag = $derived(
		cn(
			FLAG,
			block
				? 'flex w-full rounded-lg py-1'
				: cn('inline-flex py-0.5', compact ? 'rounded-md' : 'rounded-full')
		)
	);
	const staleTitle = $derived(
		staleMinutes === null ? '' : `Work has been left unrecorded for ${staleMinutes} minutes`
	);
</script>

<!-- ONE BADGE FOR BOTH LEVELS, PHASE AND ITEM, LIVE THROUGH THE REALTIME CHANNEL. THE SESSION TITLE LIVES IN THE TOOLTIP -->
<span
	class={cn(
		'max-w-full min-w-0 gap-1.5',
		block ? 'flex w-full flex-col' : 'inline-flex flex-wrap items-center'
	)}
	title={[title ? `${text}: ${title}` : text, age].filter(Boolean).join('. ')}
>
	<!-- THE CAPSULE: A LIVE DOT AND THE TOOL, THEN A HAIRLINE AND THE PHASE -->
	<span
		data-badge
		class={cn(
			'max-w-full min-w-0 items-stretch overflow-hidden border text-badge font-semibold',
			block ? 'flex w-full' : 'inline-flex',
			block ? 'rounded-lg' : compact ? 'rounded-md' : 'rounded-full',
			reviewIdle ? CAPSULE_IDLE : CAPSULE_LIVE
		)}
	>
		<span
			class={cn(
				'min-w-0 items-center gap-1.5 pr-2 pl-2.5',
				block ? 'flex flex-1 py-1' : 'inline-flex py-0.5'
			)}
		>
			<!-- THE TOOL'S OWN MARK, OR A STILL DOT FOR A TOOL WITHOUT ONE: FULL WHILE THE SESSION IS LIVE, FADED AND GREY WHEN IT IS IDLE -->
			<ToolLogo {tool} size={14} class={cn(reviewIdle && 'opacity-60 grayscale')} />
			<span class="truncate">{name}</span>
		</span>
		<span
			class={cn(
				'inline-flex shrink-0 items-center border-l border-[color-mix(in_oklab,currentColor_25%,transparent)] font-medium whitespace-nowrap tabular-nums',
				block ? 'px-2.5 py-1' : 'px-2 py-0.5'
			)}>{segment}</span
		>
	</span>
	<!-- THE FLAGS ARE SEPARATE CHIPS, NEVER INSIDE THE CAPSULE AND NEVER THE ACCENT -->
	{#if staleMinutes !== null}
		<span title={staleTitle} data-badge class={flag}>
			<PencilOff size={12} class="shrink-0 text-warning" aria-hidden="true" />Not recorded
		</span>
	{/if}
	<!-- FIRST-CLASS WAITING-FOR-A-PERSON BLOCKER (D.5) -->
	{#if waiting}
		<span
			title={`Waiting for a person (${waiting.kind}): ${waiting.detail}`}
			data-badge
			class={flag}
		>
			<Hourglass size={12} class="shrink-0 text-warning" aria-hidden="true" />Waiting {waiting.kind}
		</span>
	{/if}
	<!-- THE SAME CHIP WHEN THE PLAN'S MOCKUP IS UNREAD. AN IDLE ITEM IN REVIEW SHOWS NONE: NOTHING IS BEING BUILT -->
	{#if mockupUnread && !reviewIdle}
		<span title="Nobody has read the plan's mockup to the end yet" data-badge class={flag}>
			<EyeOff size={12} class="shrink-0 text-warning" aria-hidden="true" />Mockup not read
		</span>
	{/if}
</span>
