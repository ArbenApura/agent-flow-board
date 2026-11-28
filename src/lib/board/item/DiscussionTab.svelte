<script lang="ts">
	// IMPORTED DEP-TYPES
	import type { ItemExtras, ItemView, TabEnv } from '#lib/board/item/types.js';
	// IMPORTED DEP-MODULES
	import { onMount, tick } from 'svelte';
	// IMPORTED COMPONENTS
	import CommentCard from '#lib/board/item/CommentCard.svelte';
	import CommentComposer from '#lib/board/item/CommentComposer.svelte';
	import EmptyState from '#lib/ui/EmptyState.svelte';
	import Notice from '#lib/ui/Notice.svelte';

	// -- REQUIRED PROPS -- //

	let { detail, extras, env }: { detail: ItemView; extras: ItemExtras; env: TabEnv } = $props();

	// -- CONSTANTS -- //

	/** How long a linked comment keeps its accent ring. */
	const RING_MS = 2000;

	// -- STATES -- //

	/** The comment a link pointed at, while its ring shows. */
	let ringed = $state<string | null>(null);
	/** True when the link pointed at a comment that is no longer there. */
	let linkGone = $state(false);

	// -- REACTIVE STATES -- //

	const me = $derived(detail.me);
	const mayManage = $derived(detail.caps.includes('manage'));

	// -- FUNCTIONS -- //

	/** Scrolls to the comment named in the address (#c-<id>) and rings it, once the streamed comments are on the page. */
	async function followLink() {
		const m = /^#c-([0-9a-f-]{36})$/i.exec(location.hash);
		if (!m) {
			linkGone = false;
			return;
		}
		await tick();
		const el = document.getElementById(`c-${m[1]}`);
		if (!el) {
			linkGone = true;
			return;
		}
		linkGone = false;
		el.scrollIntoView({ block: 'center' });
		ringed = m[1];
		setTimeout(() => {
			if (ringed === m[1]) ringed = null;
		}, RING_MS);
	}

	// -- LIFECYCLES -- //

	onMount(() => {
		void followLink();
		const onHash = () => void followLink();
		addEventListener('hashchange', onHash);
		return () => removeEventListener('hashchange', onHash);
	});
</script>

<div class="flex flex-col gap-6" data-testid="discussion-tab">
	{#if env.canComment}
		<CommentComposer
			org={env.org}
			itemRef={detail.item.ref}
			itemId={detail.item.id}
			onposted={env.onchanged}
		/>
	{/if}

	{#if linkGone}
		<Notice tone="info">That comment was removed.</Notice>
	{/if}

	{#if extras.comments.length === 0}
		<EmptyState
			kind="discussion"
			title="No comments yet"
			text="Questions and notes about this item go here."
		/>
	{:else}
		<ul class="flex flex-col gap-4">
			{#each extras.comments as c (c.id)}
				{@const mine = !!me && c.authorId === me}
				<CommentCard
					comment={c}
					who={detail.people[c.authorId ?? ''] ?? 'Former member'}
					avatarV={detail.peopleV[c.authorId ?? '']}
					org={env.org}
					mayEdit={mine && env.canComment}
					mayDelete={(mine && env.canComment) || mayManage}
					mayReact={env.canComment}
					linked={ringed === c.id}
					onchanged={env.onchanged}
				/>
			{/each}
		</ul>
	{/if}
</div>
