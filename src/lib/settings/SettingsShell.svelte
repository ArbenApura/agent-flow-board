<script lang="ts">
	// IMPORTED DEP-TYPES
	import type { Snippet } from 'svelte';
	// IMPORTED ENVS
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	// IMPORTED MODULES
	import { centreActive } from '#lib/actions/centreActive.js';
	import { scrollFade } from '#lib/actions/scrollFade.js';
	import { createTabs } from '#lib/settings/tabs.svelte.js';
	import { cn } from '#lib/ui/cn.js';

	// -- REQUIRED PROPS -- //

	let { children }: { children: Snippet } = $props();

	// -- CONSTANTS -- //

	const tabs = createTabs();

	// -- REACTIVE STATES -- //

	const requested = $derived(page.url.searchParams.get('tab'));
	const known = $derived(!requested || tabs.items.some((t) => t.id === requested));
	const active = $derived((known ? requested : null) || tabs.items[0]?.id || '');
	// A heading is drawn where the group changes, and only for a tab that is really there, so a person who cannot see a section never sees an empty heading
	const entries = $derived(
		tabs.items.map((t, i) => ({
			tab: t,
			heading: t.group && t.group !== tabs.items[i - 1]?.group ? t.group : null,
			divider: i > 0 && t.group !== tabs.items[i - 1]?.group
		}))
	);

	// -- REACTIVE STATEMENTS -- //

	// A stale or hidden tab name in the address (a bookmark, a section this person cannot see) opens the first tab instead of an empty page
	$effect(() => {
		if (requested && tabs.items.length && !known)
			void goto(`?tab=${tabs.items[0].id}`, { replaceState: true });
	});
</script>

<!-- SIDE TABS FROM 1024 PX UP, A ROW OF TABS ON A PHONE AND A TABLET, WHERE A 240 PX COLUMN BESIDE THE RAIL LEFT A SECTION LESS ROOM THAN A PHONE GIVES IT. THE NAVIGATION RENDERS AFTER THE SECTIONS SO IT KNOWS THEM ALL, AND CSS PUTS IT FIRST -->
<div class="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[240px_minmax(0,1fr)] lg:gap-10">
	<div class="flex min-w-0 flex-col gap-4 lg:order-2">
		{@render children()}
	</div>
	<nav aria-label="Settings sections" class="group/fade relative order-first min-w-0 lg:order-1">
		<ul
			use:scrollFade
			use:centreActive={{ value: `${active} of ${tabs.items.length}` }}
			class="flex [scrollbar-width:none]! gap-1 overflow-x-auto overflow-y-hidden overscroll-x-contain max-lg:border-b max-lg:border-line lg:sticky lg:top-24 lg:flex-col lg:overflow-visible [&::-webkit-scrollbar]:hidden"
		>
			{#each entries as e (e.tab.id)}
				{#if e.divider}
					<li aria-hidden="true" class="my-2 w-px shrink-0 bg-line lg:hidden"></li>
				{/if}
				{#if e.heading}
					<li
						role="presentation"
						class="px-3 pt-4 pb-1 text-xs font-medium text-muted first:pt-0 max-lg:hidden"
					>
						{e.heading}
					</li>
				{/if}
				<li class="max-lg:shrink-0">
					<a
						href={`?tab=${e.tab.id}`}
						data-testid={`settings-tab-${e.tab.id}`}
						data-sveltekit-noscroll
						aria-current={active === e.tab.id ? 'page' : undefined}
						class={cn(
							'relative flex min-h-10 cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-sm whitespace-nowrap text-muted hover:bg-line/60 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent max-lg:min-h-11 max-lg:rounded-none max-lg:border-b-2 max-lg:border-transparent max-lg:px-4 max-lg:focus-visible:-outline-offset-2 lg:whitespace-normal',
							active === e.tab.id &&
								'bg-accent-soft font-medium text-accent-text before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-accent hover:bg-accent-soft hover:text-accent-text max-lg:border-accent max-lg:bg-transparent max-lg:text-ink max-lg:before:hidden'
						)}
					>
						{#if e.tab.icon}
							{@const Icon = e.tab.icon}
							<span
								aria-hidden="true"
								class={cn(
									'inline-flex shrink-0',
									active === e.tab.id ? 'text-accent' : 'text-muted'
								)}><Icon size={16} /></span
							>
						{/if}
						{e.tab.title}
					</a>
				</li>
			{/each}
		</ul>
		<!-- THE TWO FADES OF THE ROW, IN THE PAGE COLOUR IT SITS ON. THEY SHOW ONLY WHILE IT CONTINUES ON THAT SIDE -->
		<span
			class="pointer-events-none absolute top-0 bottom-px left-0 w-6 bg-[linear-gradient(to_right,var(--bg),transparent)] opacity-0 transition-opacity group-data-[fade-start]/fade:opacity-100 motion-reduce:transition-none lg:hidden"
			aria-hidden="true"
		></span>
		<span
			class="pointer-events-none absolute top-0 right-0 bottom-px w-8 bg-[linear-gradient(to_left,var(--bg),transparent)] opacity-0 transition-opacity group-data-[fade-end]/fade:opacity-100 motion-reduce:transition-none lg:hidden"
			aria-hidden="true"
		></span>
	</nav>
</div>
