<script lang="ts">
	// IMPORTED TYPES
	import type { ConfigValue } from '#lib/board/mockups.js';
	// IMPORTED MODULES
	import { centreActive } from '#lib/actions/centreActive.js';
	import { scrollFade } from '#lib/actions/scrollFade.js';
	import { cn } from '#lib/ui/cn.js';
	// IMPORTED DEP-COMPONENTS
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';

	// -- REQUIRED PROPS -- //

	let {
		screens,
		value,
		onpick,
		class: extra
	}: {
		/** The screens the mockup declared, in order. */
		screens: ConfigValue[];
		/** The key of the screen on show. */
		value: string;
		onpick: (key: string) => void;
		class?: string;
	} = $props();

	// -- REACTIVE STATES -- //

	const index = $derived(
		Math.max(
			0,
			screens.findIndex((s) => s.value === value)
		)
	);
</script>

<!-- THE SCREENS OF THE MOCKUP: DRAWN BY THE BOARD, NEVER BY THE PAGE. ONE PILL FOR EACH SCREEN THE MOCKUP DECLARED -->
<div class={cn('flex min-w-0 items-center gap-1.5', extra)} data-testid="screen-strip">
	<button
		type="button"
		aria-label="Previous screen"
		disabled={index === 0}
		onclick={() => onpick(screens[index - 1].value)}
		class="inline-flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-line bg-surface text-ink hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40 max-sm:size-11"
	>
		<ChevronLeft size={16} aria-hidden="true" />
	</button>
	<!-- THE ROW SCROLLS SIDEWAYS WHEN THE MOCKUP HAS MANY SCREENS: THE ONE ON SHOW SLIDES TO ITS MIDDLE, AND A FADE SHOWS WHERE IT CONTINUES -->
	<div class="group/fade relative min-w-0 flex-1">
		<div
			role="group"
			aria-label="Screens of this mockup"
			use:scrollFade
			use:centreActive={{ value, selector: '[aria-current="step"]' }}
			class="flex min-w-0 [scrollbar-width:none]! gap-1.5 overflow-x-auto overflow-y-hidden overscroll-x-contain [&::-webkit-scrollbar]:hidden"
		>
			{#each screens as s, i (s.value)}
				{@const on = s.value === value}
				<button
					type="button"
					aria-current={on ? 'step' : undefined}
					onclick={() => onpick(s.value)}
					class={cn(
						'inline-flex h-10 shrink-0 cursor-pointer items-center gap-2 rounded-full border pr-3.5 pl-2 text-sm whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent max-sm:h-11',
						on
							? 'border-accent bg-accent-soft font-semibold text-accent-text'
							: 'border-line bg-surface text-muted hover:text-ink'
					)}
				>
					<span
						class={cn(
							'inline-flex min-w-5 items-center justify-center rounded-full font-mono text-badge leading-5 font-semibold',
							on ? 'bg-accent text-accent-ink' : 'bg-raised text-muted'
						)}>{i + 1}</span
					>
					{s.label}
				</button>
			{/each}
		</div>
		<span
			aria-hidden="true"
			class="pointer-events-none absolute inset-y-0 left-0 w-6 bg-[linear-gradient(to_right,var(--surface),transparent)] opacity-0 transition-opacity group-data-[fade-start]/fade:opacity-100 motion-reduce:transition-none"
		></span>
		<span
			aria-hidden="true"
			class="pointer-events-none absolute inset-y-0 right-0 w-8 bg-[linear-gradient(to_left,var(--surface),transparent)] opacity-0 transition-opacity group-data-[fade-end]/fade:opacity-100 motion-reduce:transition-none"
		></span>
	</div>
	<button
		type="button"
		aria-label="Next screen"
		disabled={index === screens.length - 1}
		onclick={() => onpick(screens[index + 1].value)}
		class="inline-flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-line bg-surface text-ink hover:bg-raised focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40 max-sm:size-11"
	>
		<ChevronRight size={16} aria-hidden="true" />
	</button>
</div>
