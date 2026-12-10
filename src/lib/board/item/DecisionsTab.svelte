<script lang="ts">
	// IMPORTED DEP-TYPES
	import type { ItemView, TabEnv } from '#lib/board/item/types.js';
	// IMPORTED MODULES
	import { enhanceEvidence } from '#lib/board/evidence/enhance.js';
	import TabCard from '#lib/board/item/TabCard.svelte';
	import EmptyState from '#lib/ui/EmptyState.svelte';
	// IMPORTED DEP-COMPONENTS
	import ChevronDown from '@lucide/svelte/icons/chevron-down';

	// -- REQUIRED PROPS -- //

	let { detail, env }: { detail: ItemView; env: TabEnv } = $props();

	// -- REACTIVE STATES -- //

	const adrs = $derived(detail.decisions.filter((d) => d.kind === 'adr'));
	const settled = $derived(detail.decisions.filter((d) => d.kind === 'settled'));
</script>

<!-- DECISIONS ARE RECORDED BY AGENTS ONLY; A PERSON READS THEM (AFB-20261210-1221) -->
<div class="flex flex-col gap-6" data-testid="decisions-tab">
	{#if detail.decisions.length === 0}
		<EmptyState
			kind="decisions"
			title="No decisions recorded"
			text="Decisions explain why the work is built the way it is. The agent that plans or builds this records it here."
		/>
	{/if}

	{#if adrs.length}
		<TabCard
			collapsible
			storageKey={`afb:collapse:${env.org}:${detail.item.id}:decisions`}
			role="region"
			aria-label="Decisions"
		>
			{#snippet heading()}Decisions{/snippet}
			{#snippet meta()}<span class="text-sm text-muted tabular-nums">{adrs.length}</span>{/snippet}
			<ul>
				{#each adrs as d (d.id)}
					<li class="border-b border-line last:border-b-0" data-testid="adr">
						<details class="group">
							<summary
								class="flex min-h-12 cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-raised/60 max-sm:px-3.5 [&::-webkit-details-marker]:hidden"
							>
								<ChevronDown
									size={16}
									class="shrink-0 -rotate-90 text-muted transition-transform group-open:rotate-0 motion-reduce:transition-none"
									aria-hidden="true"
								/>
								<span
									class="min-w-10 shrink-0 rounded-[6px] bg-raised px-2 py-0.5 text-center font-mono text-xs text-muted tabular-nums"
									>ADR-{String(d.number).padStart(3, '0')}</span
								>
								<span class="min-w-0 flex-1 text-sm font-medium break-words">{d.title}</span>
							</summary>
							<div
								class="md mr-4 mb-3 ml-[27px] flex flex-col gap-2 border-l-2 border-line pl-4 max-sm:mr-3.5"
								use:enhanceEvidence={{
									html: d.contextHtml + d.decisionHtml + d.alternativesHtml + d.consequencesHtml,
									evidence: detail.evidence,
									org: env.org
								}}
							>
								{#if d.context}<h3>Context</h3>
									<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitised Markdown from the server -->
									{@html d.contextHtml}{/if}
								{#if d.decision}<h3>Decision</h3>
									<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitised Markdown from the server -->
									{@html d.decisionHtml}{/if}
								{#if d.alternatives}<h3>Alternatives</h3>
									<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitised Markdown from the server -->
									{@html d.alternativesHtml}{/if}
								{#if d.consequences}<h3>Consequences</h3>
									<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitised Markdown from the server -->
									{@html d.consequencesHtml}{/if}
							</div>
						</details>
					</li>
				{/each}
			</ul>
		</TabCard>
	{/if}

	{#if settled.length}
		<TabCard
			collapsible
			storageKey={`afb:collapse:${env.org}:${detail.item.id}:settled`}
			role="region"
			aria-label="Settled without asking"
		>
			{#snippet heading()}Settled without asking{/snippet}
			{#snippet meta()}<span class="text-sm text-muted tabular-nums">{settled.length}</span
				>{/snippet}
			<p class="border-b border-line px-4 py-2 text-xs text-muted max-sm:px-3.5">
				Questions the builder answered from the documents and the code. Ask your agent to overrule
				any of them.
			</p>
			<ul data-testid="settled-list">
				{#each settled as d (d.id)}
					<li
						class="flex flex-col gap-2 border-b border-line px-4 py-3 last:border-b-0 max-sm:px-3.5 sm:grid sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start sm:gap-4"
					>
						<div class="flex min-w-0 flex-col gap-0.5">
							<span class="text-sm font-medium break-words text-ink">{d.title}</span>
							<span class="text-sm break-words text-muted">{d.answer}</span>
						</div>
						{#if d.source}
							<span
								class="max-w-[40ch] self-start rounded-[6px] bg-raised px-2 py-0.5 text-xs break-words text-muted"
								>Source: {d.source}</span
							>
						{/if}
					</li>
				{/each}
			</ul>
		</TabCard>
	{/if}
</div>
