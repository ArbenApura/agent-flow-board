<script lang="ts">
	// IMPORTED DEP-TYPES
	import type { Component } from 'svelte';
	// IMPORTED TYPES
	import type { ConnectTabKey } from '#lib/connect/hrefs.js';
	// IMPORTED MODULES
	import { centreActive } from '#lib/actions/centreActive.js';
	import { scrollFade } from '#lib/actions/scrollFade.js';
	import { connectHref } from '#lib/connect/hrefs.js';
	import { cn } from '#lib/ui/cn.js';
	// IMPORTED DEP-COMPONENTS
	import Plug from '@lucide/svelte/icons/plug';
	import Puzzle from '@lucide/svelte/icons/puzzle';
	import Terminal from '@lucide/svelte/icons/terminal';
	// IMPORTED COMPONENTS
	import Badge from '#lib/ui/Badge.svelte';

	// -- TYPES -- //

	type PillTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';
	type TabStatus = { text: string; tone: PillTone; mono?: boolean };

	// -- REQUIRED PROPS -- //

	let {
		tab,
		org,
		status
	}: {
		tab: ConnectTabKey;
		/** The organisation slug kept in every link, or null when the person has none yet. */
		org: string | null;
		/** How each section stands right now, as the short pill on its card. */
		status: Record<ConnectTabKey, TabStatus>;
	} = $props();

	// -- CONSTANTS -- //

	const TABS: {
		key: ConnectTabKey;
		label: string;
		sub: string;
		icon: Component<{ size?: number }>;
	}[] = [
		{ key: 'tools', label: 'Tools and tokens', sub: 'Apps and tokens', icon: Plug },
		{ key: 'skills', label: 'Skills', sub: 'Install the flow skills', icon: Puzzle },
		{ key: 'bridge', label: 'Bridge', sub: 'Sign in, editor line, commands', icon: Terminal }
	];
</script>

{#snippet pill(key: ConnectTabKey, extra: string)}
	<Badge tone={status[key].tone} class={cn('tabular-nums', extra, status[key].mono && 'font-mono')}
		>{status[key].text}</Badge
	>
{/snippet}

<!-- SECTIONS OF THIS PAGE. EACH ONE IS A CARD THAT SAYS WHAT IT IS FOR AND HOW IT STANDS RIGHT NOW. A SIDEWAYS ROW OF PILLS ON A PHONE, WITH A FADE WHERE IT CONTINUES -->
<div class="group/fade relative">
	<nav
		use:scrollFade
		use:centreActive={{ value: tab }}
		class="enter -m-1 flex [scrollbar-width:none]! gap-2 overflow-x-auto overflow-y-hidden overscroll-x-contain p-1 md:grid md:grid-cols-3 md:gap-4 md:overflow-visible lg:gap-6 [&::-webkit-scrollbar]:hidden"
		aria-label="Connect sections"
		data-testid="connect-tabs"
	>
		{#each TABS as t (t.key)}
			{@const Icon = t.icon}
			<a
				href={connectHref(org, t.key)}
				aria-current={tab === t.key ? 'page' : undefined}
				class="group relative flex min-h-11 shrink-0 cursor-pointer items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3.5 shadow-[var(--elev-1)] transition-[border-color,background-color,box-shadow] duration-150 hover:border-muted aria-[current=page]:border-accent aria-[current=page]:bg-accent-soft/40 aria-[current=page]:ring-4 aria-[current=page]:ring-accent-soft max-md:py-0 md:max-lg:px-3"
			>
				<span
					class="inline-flex size-10 shrink-0 items-center justify-center rounded-lg bg-raised text-muted transition-colors group-aria-[current=page]:bg-accent group-aria-[current=page]:text-accent-ink max-md:size-auto max-md:bg-transparent max-md:group-aria-[current=page]:bg-transparent max-md:group-aria-[current=page]:text-accent-text"
					aria-hidden="true"><Icon size={20} /></span
				>
				<span class="flex min-w-0 flex-1 flex-col">
					<span class="text-sm font-semibold whitespace-nowrap text-ink">{t.label}</span>
					<span class="truncate text-xs text-muted max-lg:hidden">{t.sub}</span>
					<!-- ON A TABLET A CARD HAS ROOM FOR THE NAME ONLY, SO THE PILL TAKES THE SECOND LINE -->
					{@render pill(t.key, 'mt-1 self-start max-md:hidden lg:hidden')}
				</span>
				{@render pill(t.key, 'max-lg:hidden')}
			</a>
		{/each}
	</nav>
	<span
		class="pointer-events-none absolute inset-y-0 -left-1 w-6 bg-[linear-gradient(to_right,var(--bg),transparent)] opacity-0 transition-opacity group-data-[fade-start]/fade:opacity-100 motion-reduce:transition-none md:hidden"
		aria-hidden="true"
	></span>
	<span
		class="pointer-events-none absolute inset-y-0 -right-1 w-8 bg-[linear-gradient(to_left,var(--bg),transparent)] opacity-0 transition-opacity group-data-[fade-end]/fade:opacity-100 motion-reduce:transition-none md:hidden"
		aria-hidden="true"
	></span>
</div>
