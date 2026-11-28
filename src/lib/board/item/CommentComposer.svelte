<script lang="ts">
	// IMPORTED DEP-MODULES
	import { onMount } from 'svelte';
	// IMPORTED MODULES
	import { ApiError, api, newKey } from '#lib/board/api.js';
	import { toast } from '#lib/ui/toast.svelte.js';
	// IMPORTED COMPONENTS
	import Button from '#lib/ui/Button.svelte';
	import TabCard from '#lib/board/item/TabCard.svelte';
	import TextArea from '#lib/ui/TextArea.svelte';

	// -- REQUIRED PROPS -- //

	let {
		org,
		itemRef,
		itemId,
		onposted
	}: {
		org: string;
		itemRef: string;
		/** Keys the saved draft, so each item keeps its own. */
		itemId: string;
		/** Refetches the page's data after the comment is posted. */
		onposted: () => Promise<void>;
	} = $props();

	// -- STATES -- //

	let text = $state('');
	let busy = $state(false);
	/** True once a draft is in the browser, so the hint can say so. */
	let saved = $state(false);
	/** The draft is read once on mount; nothing is written before, so a stored draft is never wiped. */
	let restored = $state(false);

	// -- REACTIVE STATES -- //

	const draftKey = $derived(`afb:comment-draft:${itemId}`);
	const empty = $derived(text.trim().length === 0);

	// -- FUNCTIONS -- //

	async function post() {
		if (empty || busy) return;
		busy = true;
		try {
			await toast.promise(
				api(org, `/items/${itemRef}/comments`, {
					body: { body: text.trim() },
					key: newKey()
				}),
				{
					loading: 'Posting...',
					success: 'Comment posted.',
					error: (e) => (e instanceof ApiError ? e.message : 'The comment was not posted.')
				}
			);
			text = '';
		} catch {
			// The promise toast already shows the failure, and the text stays in the field
			return;
		} finally {
			busy = false;
		}
		// The comment is saved; a failed refresh of the list is the page's own error, not a failed post
		await onposted();
	}

	// -- REACTIVE STATEMENTS -- //

	// The draft follows the text, per item, until it is posted. Browser storage may be blocked: the composer works without it
	$effect(() => {
		const value = text;
		if (!restored) return;
		try {
			if (value.trim()) localStorage.setItem(draftKey, value);
			else localStorage.removeItem(draftKey);
			saved = value.trim().length > 0;
		} catch {
			saved = false;
		}
	});

	// -- LIFECYCLES -- //

	onMount(() => {
		try {
			const draft = localStorage.getItem(draftKey);
			if (draft) text = draft;
		} catch {
			// No stored draft can be read; start empty
		}
		restored = true;
	});
</script>

<!-- THE COMPOSER. THE POST BUTTON IS THE ONE PRIMARY ACTION OF THIS TAB -->
<TabCard role="region" aria-label="Comment form">
	{#snippet heading()}Add a comment{/snippet}
	<form
		class="flex flex-col gap-3 p-4 max-sm:p-3.5"
		onsubmit={(e) => {
			e.preventDefault();
			void post();
		}}
	>
		<TextArea
			label="Add a comment"
			bind:value={text}
			rows={3}
			data-testid="comment-text"
			onkeydown={(e: KeyboardEvent) => {
				// Ctrl+Enter, or Cmd+Enter on a Mac, posts the comment
				if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
					e.preventDefault();
					void post();
				}
			}}
		/>
		<div class="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
			<span class="mr-auto text-xs text-muted"
				>Ctrl+Enter to post{saved ? ' · Draft saved' : ''}</span
			>
			<Button
				type="submit"
				variant="primary"
				loading={busy}
				disabled={empty}
				data-testid="comment-submit">Post comment</Button
			>
		</div>
	</form>
</TabCard>
