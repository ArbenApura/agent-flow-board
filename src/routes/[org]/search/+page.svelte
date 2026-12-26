<script lang="ts">
	// IMPORTED DEP-TYPES
	import type { PageProps } from './$types';
	// IMPORTED MODULES
	import PageFrame from '#lib/ui/PageFrame.svelte';
	import PageHeader from '#lib/ui/PageHeader.svelte';
	import Badge from '#lib/ui/Badge.svelte';
	import Button from '#lib/ui/Button.svelte';
	import EmptyState from '#lib/ui/EmptyState.svelte';
	import TextField from '#lib/ui/TextField.svelte';

	// -- REQUIRED PROPS -- //

	let { data }: PageProps = $props();

	// -- STATES -- //

	let q = $derived(data.q);

	// -- REACTIVE STATES -- //

	const KIND: Record<string, string> = {
		item: 'Item',
		section: 'Document',
		decision: 'Decision',
		note: 'Note'
	};

	// -- FUNCTIONS -- //

	function href(h: (typeof data.hits)[number]) {
		const base = `/${data.org.slug}/${h.projectKey}`;
		if (h.kind === 'note' && h.noteRef) return `${base}/notes/${h.noteRef}`;
		return h.itemRef ? `${base}/${h.itemRef}` : base;
	}
</script>

<svelte:head><title>Search, {data.org.name}</title></svelte:head>

<PageFrame class="flex flex-col gap-4 pb-12">
	<PageHeader
		class="mb-2!"
		title="Search"
		context="Items, documents, decisions and notes across the organisation."
	/>
	<!-- ON A PHONE THE LABEL, THE FIELD AND THE BUTTON EACH TAKE THE FULL WIDTH -->
	<form method="GET" class="flex flex-col gap-2 sm:flex-row sm:items-end">
		<TextField
			label="Search items, documents, decisions and notes"
			name="q"
			type="search"
			bind:value={q}
			class="min-w-0 sm:flex-1"
			data-testid="search-q"
		/>
		{#if data.project}<input type="hidden" name="project" value={data.project} />{/if}
		<Button type="submit" variant="primary" data-testid="search-submit">Search</Button>
	</form>

	{#if !data.q}
		<p class="text-sm text-muted">Type a word or a reference. Quotes find an exact phrase.</p>
	{:else if data.hits.length === 0}
		<EmptyState
			kind="search"
			title="Nothing found"
			text={`No item, document, decision or note matches "${data.q}". Try fewer or different words.`}
		/>
	{:else}
		<ul
			class="rounded-xl border border-line bg-surface shadow-[var(--elev-1)]"
			data-testid="search-hits"
		>
			{#each data.hits as h (h.kind + h.id)}
				<li class="border-b border-line last:border-b-0">
					<a
						href={href(h)}
						class="flex min-h-12 items-center gap-3 px-3 py-2 hover:bg-raised"
						data-row
						data-testid="search-hit"
					>
						<Badge>{KIND[h.kind]}</Badge>
						<!-- THE TITLE WRAPS TO TWO LINES SO A PHONE READS MORE OF IT. THE KIND AND THE KEY KEEP THEIR WIDTH -->
						<span class="line-clamp-2 min-w-0 flex-1 text-sm font-medium text-ink">{h.title}</span>
						<span class="shrink-0 font-mono text-xs whitespace-nowrap text-muted"
							>{h.projectKey}</span
						>
					</a>
				</li>
			{/each}
		</ul>
	{/if}
</PageFrame>
