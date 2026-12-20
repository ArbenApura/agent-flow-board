<script lang="ts">
	// IMPORTED MODULES
	import { cn } from '#lib/ui/cn.js';
	// IMPORTED DEP-COMPONENTS
	import Check from '@lucide/svelte/icons/check';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import Minus from '@lucide/svelte/icons/minus';

	// -- REQUIRED PROPS -- //

	let {
		state,
		label,
		saving = false,
		onclick,
		class: extra
	}: {
		/** open, done, waived or superseded. Anything else is drawn as open. */
		state: string;
		/** The accessible name, the step key and its text. */
		label: string;
		/** A save is in flight: the box turns into a spinner and ignores clicks. */
		saving?: boolean;
		/** Given to a person who may tick this step: the mark is then a checkbox. Left out it only shows the state. */
		onclick?: () => void;
		class?: string;
	} = $props();

	// -- CONSTANTS -- //

	const BOX = 'flex size-5 shrink-0 items-center justify-center rounded-[6px] border-[1.5px]';
	// A 44 px touch target around the 20 px box, without growing the row
	const BUTTON =
		'relative cursor-pointer before:absolute before:-inset-3.5 aria-disabled:cursor-not-allowed';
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

{#snippet icon()}
	{#if saving}
		<LoaderCircle
			size={18}
			strokeWidth={2.5}
			class="animate-spin motion-reduce:animate-none"
			aria-hidden="true"
		/>
	{:else if state === 'done'}
		<Check size={14} strokeWidth={3} aria-hidden="true" />
	{:else if state === 'waived' || state === 'superseded'}
		<Minus size={14} strokeWidth={3} aria-hidden="true" />
	{/if}
{/snippet}

<!-- THE STATE OF ONE STEP. THE STATUS COLOURS ARE FIXED TOKENS, NEVER THE ORG ACCENT -->
{#if onclick}
	<button
		type="button"
		role="checkbox"
		aria-checked={state === 'done'}
		aria-label={label}
		aria-busy={saving}
		aria-disabled={saving}
		onclick={() => {
			// Not the disabled attribute: a disabled button loses keyboard focus while the save runs
			if (!saving) onclick();
		}}
		class={cn(
			BOX,
			BUTTON,
			saving ? 'border-transparent bg-transparent text-muted' : (LOOK[state] ?? LOOK.open),
			!saving && state === 'open' && 'hover:border-ink',
			extra
		)}
	>
		{@render icon()}
	</button>
{:else}
	<span
		role="img"
		aria-label={`${label}, ${WORD[state] ?? 'open'}`}
		class={cn(BOX, LOOK[state] ?? LOOK.open, extra)}
	>
		{@render icon()}
	</span>
{/if}
