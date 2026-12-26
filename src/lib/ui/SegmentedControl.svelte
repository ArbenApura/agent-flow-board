<script lang="ts">
	// IMPORTED DEP-TYPES
	import type { Component } from 'svelte';
	// IMPORTED MODULES
	import { centreActive } from '#lib/actions/centreActive.js';
	import { cn } from '#lib/ui/cn.js';

	// -- TYPES -- //

	/** An option may carry a small icon beside its label. */
	type Option = {
		value: string;
		label: string;
		/** A small count after the label, in tabular figures. */
		count?: number;
		icon?: Component<{ size?: number; class?: string; 'aria-hidden'?: 'true' }>;
	};

	// -- REQUIRED PROPS -- //

	let {
		options,
		value = $bindable(),
		label,
		onchange,
		compactOnPhone = false,
		class: extra
	}: {
		options: Option[];
		value?: string;
		/** Names the group for screen readers. */
		label: string;
		onchange?: (value: string) => void;
		/** On a phone an option that has an icon shows the icon only, so a long row fits. The label stays for screen readers. */
		compactOnPhone?: boolean;
		class?: string;
	} = $props();

	// -- FUNCTIONS -- //

	function pick(next: string) {
		value = next;
		onchange?.(next);
	}

	// Arrow keys move the choice, as in a native radio group
	function onKey(e: KeyboardEvent, index: number) {
		const step =
			e.key === 'ArrowRight' || e.key === 'ArrowDown'
				? 1
				: e.key === 'ArrowLeft' || e.key === 'ArrowUp'
					? -1
					: 0;
		if (!step) return;
		e.preventDefault();
		const nextIndex = (index + step + options.length) % options.length;
		pick(options[nextIndex].value);
		const radios = (e.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLElement>(
			'[role=radio]'
		);
		radios?.[nextIndex]?.focus();
	}
</script>

<!-- EVERY CHOICE KEEPS ITS LABEL AND COUNT ON ONE LINE. A ROW WIDER THAN ITS PLACE SCROLLS INSIDE ITSELF, IT NEVER PUSHES THE PAGE -->
<div
	role="radiogroup"
	aria-label={label}
	use:centreActive={{ value, selector: '[aria-checked="true"]' }}
	class={cn(
		'inline-flex h-10 max-w-full [scrollbar-width:none]! items-stretch overflow-x-auto overflow-y-hidden overscroll-x-contain rounded-lg border border-line bg-raised p-0.5 max-sm:h-11 [&::-webkit-scrollbar]:hidden',
		extra
	)}
>
	{#each options as opt, i (opt.value)}
		<button
			type="button"
			role="radio"
			aria-checked={value === opt.value}
			tabindex={value === opt.value || (value === undefined && i === 0) ? 0 : -1}
			onclick={() => pick(opt.value)}
			onkeydown={(e) => onKey(e, i)}
			class={cn(
				'inline-flex h-full min-w-max cursor-pointer items-center justify-center gap-1.5 rounded-md px-3 text-sm font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent max-sm:px-2.5',
				compactOnPhone && opt.icon && 'max-sm:min-w-11',
				value === opt.value
					? 'bg-surface text-ink shadow-[0_0_0_1px_var(--line)]'
					: 'text-muted hover:text-ink'
			)}
		>
			{#if opt.icon}
				{@const Icon = opt.icon}
				<Icon size={16} class="shrink-0" aria-hidden="true" />
			{/if}
			<!-- A SHORT LABEL ALONE STILL FILLS A 64 PX BUTTON -->
			<span
				class={compactOnPhone && opt.icon
					? 'max-sm:sr-only'
					: !opt.icon && opt.count === undefined
						? 'min-w-10'
						: ''}>{opt.label}</span
			>
			{#if opt.count !== undefined}
				<span data-count class="text-xs tabular-nums">{opt.count.toLocaleString('en')}</span>
			{/if}
		</button>
	{/each}
</div>
