<script lang="ts">
	// IMPORTED MODULES
	import { cn } from '#lib/ui/cn.js';
	// IMPORTED DEP-COMPONENTS
	import Check from '@lucide/svelte/icons/check';
	import Minus from '@lucide/svelte/icons/minus';

	// -- REQUIRED PROPS -- //

	let {
		state,
		label,
		class: extra
	}: {
		/** open, done, waived or superseded. Anything else is drawn as open. */
		state: string;
		/** The accessible name, the step key and its text. */
		label: string;
		class?: string;
	} = $props();

	// -- CONSTANTS -- //

	// Steps are recorded by agents, so the mark only shows the state: no button, no pointer (AFB-20261210-1221)
	const BOX = 'flex size-5 shrink-0 items-center justify-center rounded-[6px] border-[1.5px]';
	const LOOK: Record<string, string> = {
		open: 'border-muted bg-surface',
		done: 'border-success bg-success-soft text-success',
		waived: 'border-warning bg-warning-soft text-warning',
		superseded: 'border-muted bg-raised text-muted'
	};
	const WORD: Record<string, string> = {
		open: 'open',
		done: 'done',
		waived: 'waived',
		superseded: 'superseded'
	};
</script>

<!-- THE STATE OF ONE STEP. THE STATUS COLOURS ARE FIXED TOKENS, NEVER THE ORG ACCENT -->
<span
	role="img"
	aria-label={`${label}, ${WORD[state] ?? 'open'}`}
	class={cn(BOX, LOOK[state] ?? LOOK.open, extra)}
>
	{#if state === 'done'}
		<Check size={14} strokeWidth={3} aria-hidden="true" />
	{:else if state === 'waived' || state === 'superseded'}
		<Minus size={14} strokeWidth={3} aria-hidden="true" />
	{/if}
</span>
