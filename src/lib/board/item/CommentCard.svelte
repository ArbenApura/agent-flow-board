<script lang="ts">
	// IMPORTED DEP-TYPES
	import type { ItemExtras } from '#lib/board/item/types.js';
	import type { Reaction, ReactionSummary } from '#lib/shared/reactions.js';
	// IMPORTED CONSTANTS
	import { REACTIONS, REACTION_NAMES } from '#lib/shared/reactions.js';
	// IMPORTED DEP-MODULES
	import { untrack } from 'svelte';
	// IMPORTED MODULES
	import { ApiError, api, newKey } from '#lib/board/api.js';
	import { ago, fullDate } from '#lib/board/status.js';
	import { cn } from '#lib/ui/cn.js';
	import { askConfirm } from '#lib/ui/confirm.svelte.js';
	import { toast } from '#lib/ui/toast.svelte.js';
	// IMPORTED DEP-COMPONENTS
	import Link from '@lucide/svelte/icons/link';
	import Pencil from '@lucide/svelte/icons/pencil';
	import SmilePlus from '@lucide/svelte/icons/smile-plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	// IMPORTED COMPONENTS
	import ActionMenu, { type MenuItem } from '#lib/ui/ActionMenu.svelte';
	import Avatar from '#lib/ui/Avatar.svelte';
	import Badge from '#lib/ui/Badge.svelte';
	import Button from '#lib/ui/Button.svelte';
	import Popover from '#lib/ui/Popover.svelte';
	import TextArea from '#lib/ui/TextArea.svelte';
	import Tooltip from '#lib/ui/Tooltip.svelte';

	// -- REQUIRED PROPS -- //

	let {
		comment: c,
		who,
		avatarV,
		org,
		mayEdit,
		mayDelete,
		mayReact,
		linked,
		onchanged
	}: {
		comment: Comment;
		/** The author's name as the page shows it. */
		who: string;
		avatarV: number | undefined;
		org: string;
		mayEdit: boolean;
		mayDelete: boolean;
		mayReact: boolean;
		/** True for the two seconds after a link to this comment was opened. */
		linked: boolean;
		onchanged: () => Promise<void>;
	} = $props();

	// -- TYPES -- //

	type Comment = ItemExtras['comments'][number];

	// -- STATES -- //

	// The edit lives in the keyed card, so a refresh of the page's data keeps what is being typed
	let editing = $state(false);
	let draft = $state('');
	let saving = $state(false);
	let picking = $state(false);
	/** The reactions shown, updated from the server's answer at once so a tap is seen before the page refetches. */
	let local = $state<ReactionSummary[] | null>(null);
	let reacting = $state(false);
	/** True once the comment is deleted, until the refetched list no longer has it. */
	let gone = $state(false);

	// -- REACTIVE STATES -- //

	const reactions = $derived(local ?? c.reactions);
	// Only what the person may do: the author edits, the author or an admin deletes, anyone copies the link
	const menu = $derived<MenuItem[]>([
		...(mayEdit ? [{ label: 'Edit', icon: Pencil, onselect: startEdit }] : []),
		{ label: 'Copy link', icon: Link, onselect: () => void copyLink() },
		...(mayDelete
			? [{ label: 'Delete', icon: Trash2, danger: true, onselect: () => void remove() }]
			: [])
	]);

	// -- FUNCTIONS -- //

	/** "You", "You and Mira Hoxha", "Arben, Mira and Jon". */
	function namesOf(names: string[]) {
		if (names.length <= 1) return names[0] ?? '';
		return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
	}

	function startEdit() {
		draft = c.body;
		editing = true;
	}

	/** Saves the new text. On a failure the field stays open with what was typed. */
	async function save() {
		const body = draft.trim();
		if (!body || saving) return;
		if (body === c.body) {
			editing = false;
			return;
		}
		saving = true;
		try {
			await api(org, `/comments/${c.id}`, {
				method: 'PATCH',
				body: { body, expectVersion: c.version },
				key: newKey()
			});
			editing = false;
			toast.success('Comment saved.');
			await onchanged();
		} catch (e) {
			toast.error(e instanceof ApiError ? e.message : 'The comment was not saved.');
		} finally {
			saving = false;
		}
	}

	async function remove() {
		if (
			!(await askConfirm({
				title: 'Delete this comment?',
				body: 'It is removed for everyone who reads this item. This cannot be undone.',
				confirmLabel: 'Delete',
				tone: 'danger'
			}))
		)
			return;
		try {
			await api(org, `/comments/${c.id}`, { method: 'DELETE', key: newKey() });
		} catch (e) {
			toast.error(e instanceof ApiError ? e.message : 'The comment was not deleted.');
			return;
		}
		// The card goes at once, before the refetched list arrives
		gone = true;
		toast.success('Comment deleted.');
		await onchanged();
	}

	async function copyLink() {
		try {
			await navigator.clipboard.writeText(
				`${location.origin}${location.pathname}?tab=discussion#c-${c.id}`
			);
			toast.success('Link copied.');
		} catch {
			toast.error('The link could not be copied.');
		}
	}

	/** Adds the reaction, or takes it back when it is already the person's own. */
	async function react(emoji: Reaction) {
		if (reacting) return;
		reacting = true;
		try {
			const r = await api<{ reactions: ReactionSummary[] }>(org, `/comments/${c.id}/reactions`, {
				body: { emoji },
				key: newKey()
			});
			// The server's answer shows at once; it gives way when the refetched comment arrives
			local = r.reactions;
		} catch (e) {
			toast.error(e instanceof ApiError ? e.message : 'The reaction was not saved.');
			return;
		} finally {
			reacting = false;
		}
		await onchanged();
	}

	// -- REACTIVE STATEMENTS -- //

	// A new copy of the comment from the page's data replaces the answer shown after a tap
	$effect(() => {
		void c.reactions;
		untrack(() => (local = null));
	});
</script>

{#if !gone}
	<li class="flex scroll-mt-24 items-start gap-3" data-testid="comment" id={`c-${c.id}`}>
		<Avatar name={who} userId={c.authorId} v={avatarV} size={32} class="mt-0.5" />
		<div
			class={cn(
				'min-w-0 flex-1 rounded-xl border bg-surface p-4 shadow-[var(--elev-1)] transition-[box-shadow,border-color] duration-700 ease-out motion-reduce:transition-none max-sm:p-3.5',
				linked ? 'border-accent ring-4 ring-accent-soft' : 'border-line'
			)}
		>
			<div class="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
				<span class="text-sm font-medium text-ink">{who}</span>
				<Tooltip text={fullDate(c.createdAt)}
					>{#snippet children({ props })}<span {...props}
							><time datetime={new Date(c.createdAt).toISOString()}>{ago(c.createdAt)}</time><span
								class="sr-only">, {fullDate(c.createdAt)}</span
							></span
						>{/snippet}</Tooltip
				>
				{#if c.editedAt}
					<Tooltip text={`Edited ${fullDate(c.editedAt)}`}
						>{#snippet children({ props })}<span {...props}
								>· edited<span class="sr-only">, {fullDate(c.editedAt ?? c.createdAt)}</span></span
							>{/snippet}</Tooltip
					>
				{/if}
				{#if c.untrusted}<Badge tone="warning">guest</Badge>{/if}
				<span class="flex-1"></span>
				<span class="-my-1.5 -mr-1.5 inline-flex">
					<ActionMenu items={menu} label="More actions for this comment" size="sm" />
				</span>
			</div>

			{#if editing}
				<!-- EDIT IN PLACE: THE BODY BECOMES A FIELD; THE REACTIONS STAY -->
				<form
					class="flex flex-col gap-3"
					onsubmit={(e) => {
						e.preventDefault();
						void save();
					}}
				>
					<TextArea
						label="Edit comment"
						bind:value={draft}
						rows={3}
						onkeydown={(e: KeyboardEvent) => {
							if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
								e.preventDefault();
								void save();
							} else if (e.key === 'Escape') editing = false;
						}}
					/>
					<div class="flex flex-wrap items-center justify-end gap-2">
						<Button disabled={saving} onclick={() => (editing = false)}>Cancel</Button>
						<Button type="submit" variant="primary" loading={saving} disabled={!draft.trim()}
							>Save</Button
						>
					</div>
				</form>
			{:else}
				<div class="md">
					<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitised Markdown from the server -->
					{@html c.html}
				</div>
			{/if}

			{#if reactions.length > 0 || mayReact}
				<!-- REACTIONS: ONE CHIP PER EMOJI WITH ITS COUNT, MINE IN THE ACCENT, WHO REACTED ON HOVER -->
				<div class="mt-3 flex flex-wrap items-center gap-1.5">
					{#each reactions as r (r.emoji)}
						<Tooltip text={namesOf(r.names)}
							>{#snippet children({ props })}<button
									{...props}
									type="button"
									aria-disabled={!mayReact || reacting || undefined}
									aria-pressed={r.mine}
									aria-label={`${REACTION_NAMES[r.emoji]}, ${r.count}. ${namesOf(r.names)}`}
									class={cn(
										'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent aria-disabled:cursor-not-allowed motion-reduce:transition-none max-sm:h-11 max-sm:px-3',
										r.mine
											? 'border-accent bg-accent-soft text-accent-text'
											: 'border-line bg-surface text-ink hover:bg-raised'
									)}
									onclick={() => mayReact && react(r.emoji)}
									><span class="text-sm leading-none" aria-hidden="true">{r.emoji}</span
									>{r.count}</button
								>{/snippet}</Tooltip
						>
					{/each}
					{#if mayReact}
						<Popover bind:open={picking} placement="bottom-start" role="menu" label="Reactions">
							{#snippet trigger({ props, toggle })}
								<Button
									variant="subtle"
									iconOnly
									size="sm"
									aria-label="Add a reaction"
									title="Add a reaction"
									class="text-muted"
									onclick={toggle}
									{...props}><SmilePlus size={18} /></Button
								>
							{/snippet}
							{#snippet children({ close })}
								<div class="flex gap-0.5" role="presentation">
									{#each REACTIONS as emoji (emoji)}
										{@const mine = reactions.some((r) => r.emoji === emoji && r.mine)}
										<button
											type="button"
											role="menuitemcheckbox"
											aria-checked={mine}
											aria-label={REACTION_NAMES[emoji]}
											title={REACTION_NAMES[emoji]}
											class={cn(
												'inline-flex size-10 cursor-pointer items-center justify-center rounded-lg text-xl leading-none hover:bg-raised focus-visible:bg-raised focus-visible:outline-none max-sm:size-11',
												mine && 'bg-accent-soft'
											)}
											onclick={() => {
												close();
												void react(emoji);
											}}>{emoji}</button
										>
									{/each}
								</div>
							{/snippet}
						</Popover>
					{/if}
				</div>
			{/if}
		</div>
	</li>
{/if}
