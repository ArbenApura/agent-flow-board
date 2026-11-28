<script lang="ts" module>
	// -- CONSTANTS -- //

	/** The kinds the file route shows inline and the preview can draw. A PDF opens in a new tab: the route's sandbox blocks an embedded one. */
	export const PREVIEW_IMAGE = ['png', 'jpg', 'jpeg', 'webp', 'gif'];
	export const PREVIEW_VIDEO = ['mp4', 'webm'];

	// -- FUNCTIONS -- //

	export const extOf = (filename: string) =>
		filename.includes('.') ? (filename.split('.').pop()?.toLowerCase() ?? '') : '';
	export const isPreviewable = (filename: string) =>
		[...PREVIEW_IMAGE, ...PREVIEW_VIDEO].includes(extOf(filename));
</script>

<script lang="ts">
	// IMPORTED MODULES
	import { cn } from '#lib/ui/cn.js';
	// IMPORTED DEP-COMPONENTS
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Download from '@lucide/svelte/icons/download';
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import ImageOff from '@lucide/svelte/icons/image-off';
	// IMPORTED COMPONENTS
	import Badge from '#lib/ui/Badge.svelte';
	import Button from '#lib/ui/Button.svelte';
	import ResponsiveModal from '#lib/ui/ResponsiveModal.svelte';

	// -- TYPES -- //

	type PreviewFile = { id: string; caption: string; filename: string };

	// -- REQUIRED PROPS -- //

	let {
		files,
		openId,
		org,
		onmove,
		onclose
	}: {
		/** The previewable files of the list, in its order. */
		files: PreviewFile[];
		/** The file on show, or null when the preview is closed. */
		openId: string | null;
		org: string;
		/** Moves to another file of the list. */
		onmove: (id: string) => void;
		onclose: () => void;
	} = $props();

	// -- STATES -- //

	/** The last file shown, kept through the close transition so the dialog does not go blank. */
	let held = $state<PreviewFile | null>(null);
	/** What the picture or video on show is doing, by file id. */
	let loadState = $state<Record<string, 'loaded' | 'failed'>>({});

	// -- REACTIVE STATES -- //

	const index = $derived(openId ? files.findIndex((f) => f.id === openId) : -1);
	const current = $derived(index >= 0 ? files[index] : null);
	const shown = $derived(current ?? held);
	const kind = $derived(
		shown ? (PREVIEW_VIDEO.includes(extOf(shown.filename)) ? 'video' : 'image') : 'image'
	);
	const fileUrl = $derived(shown ? `/${org}/attachment/${shown.id}` : '');
	const view = $derived(shown ? (loadState[shown.id] ?? 'loading') : 'loading');

	// -- FUNCTIONS -- //

	function step(by: number) {
		if (files.length < 2 || index < 0) return;
		onmove(files[(index + by + files.length) % files.length].id);
	}

	function onKey(e: KeyboardEvent) {
		if (!current) return;
		// A field or the video's own controls keep their arrow keys
		const t = e.target as HTMLElement | null;
		if (t?.closest('input, textarea, select, video, [contenteditable="true"]')) return;
		if (e.key === 'ArrowRight') {
			e.preventDefault();
			step(1);
		} else if (e.key === 'ArrowLeft') {
			e.preventDefault();
			step(-1);
		}
	}

	// -- REACTIVE STATEMENTS -- //

	$effect(() => {
		if (current) held = current;
	});

	// A file removed from the list while it is open closes the preview
	$effect(() => {
		if (openId && index < 0) onclose();
	});
</script>

<svelte:window onkeydown={onKey} />

<!-- THE PREVIEW. MOUNTED WITH open, NEVER INSIDE AN {#if}, AND IT KEEPS ITS FILE WHILE IT CLOSES -->
<ResponsiveModal
	open={current !== null}
	{onclose}
	title={shown?.caption ?? 'File preview'}
	size="full"
	flush
>
	{#snippet heading()}
		{#if shown}
			<span class="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
				<span class="min-w-0 truncate">{shown.caption}</span>
				<Badge>{index + 1} of {files.length}</Badge>
				<span class="min-w-0 truncate font-mono text-xs font-normal text-muted max-sm:hidden"
					>{shown.filename}</span
				>
			</span>
		{/if}
	{/snippet}
	{#snippet actions()}
		{#if shown}
			<Button
				size="sm"
				href={`${fileUrl}?download=1`}
				download={shown.filename}
				aria-label={`Download ${shown.caption}`}
				class="max-sm:w-11 max-sm:px-0"
			>
				<Download size={16} aria-hidden="true" /><span class="max-sm:sr-only">Download</span>
			</Button>
			<Button
				size="sm"
				href={fileUrl}
				target="_blank"
				rel="noopener"
				aria-label={`Open ${shown.caption} in a new tab`}
				class="max-sm:w-11 max-sm:px-0"
			>
				<ExternalLink size={16} aria-hidden="true" /><span class="max-sm:sr-only"
					>Open in new tab</span
				>
			</Button>
		{/if}
	{/snippet}

	{#if shown}
		<div
			class="relative min-w-0 flex-1 overflow-hidden bg-raised"
			role="group"
			aria-label="File preview. Left and right arrow keys move between files."
		>
			<div class="absolute inset-0 flex items-center justify-center p-6 max-sm:px-3 max-sm:py-16">
				{#key shown.id}
					{#if view === 'failed'}
						<!-- THE FILE COULD NOT BE DRAWN HERE -->
						<div
							class="flex w-full max-w-sm flex-col items-center gap-3 rounded-xl border border-line bg-surface p-6 text-center shadow-[var(--elev-1)]"
						>
							<span
								class="flex size-12 items-center justify-center rounded-xl bg-raised text-muted"
							>
								<ImageOff size={24} aria-hidden="true" />
							</span>
							<h3 class="text-base font-semibold text-ink">This file can't be shown here</h3>
							<p class="text-sm text-muted">{shown.caption} · {shown.filename}</p>
							<div class="mt-1 flex flex-wrap justify-center gap-2">
								<Button href={fileUrl} target="_blank" rel="noopener"
									><ExternalLink size={16} aria-hidden="true" />Open in new tab</Button
								>
								<Button href={`${fileUrl}?download=1`} download={shown.filename}
									><Download size={16} aria-hidden="true" />Download</Button
								>
							</div>
						</div>
					{:else}
						{#if view === 'loading'}
							<!-- LOADING PLACEHOLDER IN THE SHAPE OF A PHONE SCREENSHOT, OVER THE FILE WHILE IT ARRIVES -->
							<div
								class="absolute aspect-[9/16] h-[min(78%,720px)] max-w-full rounded-lg bg-surface motion-safe:animate-pulse"
								role="status"
								aria-busy="true"
								aria-label="Loading"
							></div>
						{/if}
						{#if kind === 'video'}
							<!-- svelte-ignore a11y_media_has_caption -->
							<video
								src={fileUrl}
								controls
								preload="metadata"
								aria-label={shown.caption}
								class="max-h-full max-w-full rounded-sm border border-line bg-ink shadow-[var(--elev-2)]"
								onloadedmetadata={() => (loadState[shown.id] = 'loaded')}
								onerror={() => (loadState[shown.id] = 'failed')}
							></video>
						{:else}
							<img
								src={fileUrl}
								alt={shown.caption}
								class={cn(
									'max-h-full max-w-full rounded-sm border border-line object-contain shadow-[var(--elev-2)]',
									view === 'loading' && 'opacity-0'
								)}
								onload={() => (loadState[shown.id] = 'loaded')}
								onerror={() => (loadState[shown.id] = 'failed')}
							/>
						{/if}
					{/if}
				{/key}
			</div>
			{#if files.length > 1}
				<!-- THE BUTTON KEEPS ITS OWN relative POSITION, SO A WRAPPER PLACES IT AT THE SIDE -->
				<span class="absolute top-1/2 left-4 -translate-y-1/2 max-sm:left-2">
					<Button
						iconOnly
						aria-label="Previous file"
						class="shadow-[var(--elev-2)]"
						onclick={() => step(-1)}><ChevronLeft size={20} /></Button
					>
				</span>
				<span class="absolute top-1/2 right-4 -translate-y-1/2 max-sm:right-2">
					<Button
						iconOnly
						aria-label="Next file"
						class="shadow-[var(--elev-2)]"
						onclick={() => step(1)}><ChevronRight size={20} /></Button
					>
				</span>
			{/if}
		</div>
	{/if}
</ResponsiveModal>
