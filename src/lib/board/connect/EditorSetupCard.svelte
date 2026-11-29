<script lang="ts">
	// IMPORTED MODULES
	import { BRIDGE_PROGRAM, INSTALL_COMMAND, NODE_REQUIREMENT } from '#lib/connect/bridgeInstall.js';
	import { cn } from '#lib/ui/cn.js';
	// IMPORTED DEP-COMPONENTS
	import Activity from '@lucide/svelte/icons/activity';
	import Check from '@lucide/svelte/icons/check';
	import CircleCheck from '@lucide/svelte/icons/circle-check';
	// IMPORTED COMPONENTS
	import Card from '#lib/ui/Card.svelte';
	import CopyButton from '#lib/ui/CopyButton.svelte';
	import PromptPreview from '#lib/ui/PromptPreview.svelte';
	import CommandBlock from '#lib/board/connect/CommandBlock.svelte';

	// -- REQUIRED PROPS -- //

	let {
		brief,
		canSetUp,
		signedIn,
		commandsHref
	}: {
		/** The setup prompt, built on the server for this organisation. Empty when it could not be built. */
		brief: string;
		canSetUp: boolean;
		/** Once the bridge is signed in the moves show a check. */
		signedIn: boolean;
		/** Where the list of every bridge command is, for the pointer under the install command. */
		commandsHref: string;
	} = $props();

	// -- CONSTANTS -- //

	const NEEDS = [NODE_REQUIREMENT, 'Installed globally', 'Works for every tool you use'] as const;
</script>

{#snippet node(n: number)}
	<span
		class={cn(
			'relative inline-flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
			signedIn ? 'bg-success-soft text-success' : 'bg-accent-soft text-accent-text'
		)}
		aria-hidden="true"
		>{#if signedIn}<Check size={14} />{:else}{n}{/if}</span
	>
{/snippet}

<!-- SHOW YOUR FLOW ITEM IN YOUR EDITOR: THREE MOVES, THE FIRST ONE IS THE BRIDGE ITSELF -->
<Card
	data-testid="editor-setup"
	icon={Activity}
	title="Show your flow item in your editor"
	description="Claude Code only. Three moves, no token to make. Afterwards each conversation shows the item it works on."
>
	<ol data-testid="editor-moves">
		<!-- 1. THE BRIDGE -->
		<li class="relative flex gap-4 pb-6">
			<span class="absolute top-8 bottom-0 left-[11px] w-px bg-line" aria-hidden="true"></span>
			{@render node(1)}
			<div class="min-w-0 flex-1" data-testid="bridge-install-step">
				<h3 class="text-sm font-semibold text-ink">Install the bridge</h3>
				<p class="mt-0.5 text-sm text-muted">
					One command, once per computer. Globally, because the hooks call it on every tool call and
					npx is too slow for that.
				</p>
				<div class="mt-3"><CommandBlock code={INSTALL_COMMAND} testid="bridge-install" /></div>
				<ul class="mt-3 flex flex-wrap gap-2 text-xs text-muted" aria-label="Needs">
					{#each NEEDS as n (n)}
						<li
							class="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1"
						>
							<CircleCheck size={14} class="text-success" aria-hidden="true" />{n}
						</li>
					{/each}
				</ul>
				<p class="mt-3 text-sm text-muted">
					Check it: <span class="font-mono text-xs text-ink">{BRIDGE_PROGRAM}</span> with no
					arguments should list <span class="font-mono text-xs text-ink">setup</span>.
					<a href={commandsHref} class="cursor-pointer font-medium text-accent-text hover:underline"
						>Every bridge command</a
					> is further down.
				</p>
			</div>
		</li>
		<!-- 2. THE PROMPT -->
		<li class="relative flex gap-4 pb-6">
			<span class="absolute top-8 bottom-0 left-[11px] w-px bg-line" aria-hidden="true"></span>
			{@render node(2)}
			<div class="min-w-0 flex-1">
				<h3 class="text-sm font-semibold text-ink">Paste the setup prompt into Claude Code</h3>
				<p class="mt-0.5 text-sm text-muted">
					The agent checks the bridge, shows you its plan, signs the bridge in as you, writes the
					hooks of this repo (backing up the old file) and installs the editor mod. It asks before
					each write, and you can stop it at any step.
				</p>
				<!-- ONE PLAIN BUTTON: CREATE TOKEN STAYS THE ONLY PRIMARY ACTION OF THE PAGE -->
				<div class="mt-3 grid grid-cols-1 gap-2 sm:flex" data-testid="editor-actions">
					<CopyButton
						text={brief}
						label="Copy setup prompt"
						disabled={!canSetUp || !brief}
						data-testid="editor-copy"
					/>
				</div>
				{#if brief}<PromptPreview text={brief} mode="disclosure" testid="editor-preview" />{/if}
			</div>
		</li>
		<!-- 3. RELOAD -->
		<li class="relative flex gap-4">
			{@render node(3)}
			<div class="min-w-0 flex-1">
				<h3 class="text-sm font-semibold text-ink">Reload Claude Code</h3>
				<p class="mt-0.5 text-sm text-muted">
					Run <span class="font-mono text-xs text-ink">/reload-plugins</span> or start a new conversation.
					Once the conversation claims an item, this line shows above your message box:
				</p>
				<!-- WHAT YOU WILL SEE: THE BAND CLAUDE CODE SHOWS, PART FOR PART, WITH GENERIC WORDS. ON A PHONE THE TITLE TAKES ITS OWN ROW -->
				<div
					class="mt-3 flex min-w-0 items-center gap-x-1.5 gap-y-1 rounded-lg border border-line bg-raised px-3 py-2.5 text-xs whitespace-nowrap text-muted max-sm:flex-wrap"
					data-testid="editor-sketch"
					aria-label="Example of the line"
				>
					<span class="shrink-0 font-mono font-semibold text-ink">LOGIN_FIX</span>
					<span aria-hidden="true">·</span>
					<span class="shrink-0 text-accent-text">PRJ-20261115-0905</span>
					<span aria-hidden="true" class="max-sm:hidden">·</span>
					<span class="min-w-0 truncate text-ink max-sm:order-last max-sm:basis-full"
						>Fix the sign in redirect loop</span
					>
					<span aria-hidden="true">·</span>
					<span class="shrink-0 font-mono font-semibold text-ink tabular-nums">40%</span>
					<span aria-hidden="true">·</span>
					<span class="shrink-0 font-medium text-info">IN PROGRESS</span>
				</div>
				<p class="mt-2 text-xs text-muted">
					The conversation's short name, the item (a link to it), its title, how far it is and its
					status. It names that one item and nothing else.
				</p>
			</div>
		</li>
	</ol>
</Card>
