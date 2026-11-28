<script lang="ts">
	// IMPORTED TYPES
	import type { TabEnv } from '#lib/board/item/types.js';
	import type { ReportView } from '#lib/server/web/itemReport.js';
	// IMPORTED DEP-MODULES
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	// IMPORTED MODULES
	import { ApiError, api, newKey } from '#lib/board/api.js';
	import { ago } from '#lib/board/status.js';
	import { askConfirm } from '#lib/ui/confirm.svelte.js';
	import { toast } from '#lib/ui/toast.svelte.js';
	// IMPORTED DEP-COMPONENTS
	import Download from '@lucide/svelte/icons/download';
	import ImageOff from '@lucide/svelte/icons/image-off';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	// IMPORTED COMPONENTS
	import Button from '#lib/ui/Button.svelte';
	import Notice from '#lib/ui/Notice.svelte';

	// -- REQUIRED PROPS -- //

	let { env, report }: { env: TabEnv; report: ReportView } = $props();

	// -- STATES -- //

	let removing = $state(false);
	let removeError = $state('');
	// The pages whose picture did not load, by the address that failed, so a rebuilt report starts clean
	let failed = $state<Record<string, boolean>>({});

	// -- REACTIVE STATES -- //

	const size = $derived(
		report.bytes < 1024
			? `${report.bytes} B`
			: report.bytes < 1_048_576
				? `${Math.round(report.bytes / 1024)} KB`
				: `${(report.bytes / 1_048_576).toFixed(1)} MB`
	);
	const facts = $derived(
		[
			`Built ${ago(report.updatedAt)}${report.builtBy ? ` by ${report.builtBy}` : ''}`,
			`${report.pages} ${report.pages === 1 ? 'page' : 'pages'}`,
			size
		].join(' · ')
	);

	// -- FUNCTIONS -- //

	async function remove() {
		removeError = '';
		const yes = await askConfirm({
			title: 'Remove this report?',
			body: 'The PDF and its pages are deleted. The plan is not changed.',
			confirmLabel: 'Remove',
			tone: 'danger'
		});
		if (!yes) return;
		// The button is busy only while the report is being removed, not while the question is open
		removing = true;
		try {
			await api(env.org, `/report?item=${encodeURIComponent(report.item)}`, {
				method: 'DELETE',
				key: newKey()
			});
			toast.success('Report removed.');
			// The tab is gone with the report, so the page goes back to the plan
			await goto(page.url.pathname, { invalidateAll: true });
		} catch (e) {
			removeError =
				e instanceof ApiError && e.message
					? e.message
					: 'The report could not be removed. Try again.';
		} finally {
			removing = false;
		}
	}
</script>

<!-- THE REPORT TAB OF A PLAN: ONE HEADER CARD WITH THE DOWNLOAD, THEN THE PAGES OF THE PDF AS PICTURES IN READING ORDER (AFB-20261128-1144) -->
<div class="flex flex-col gap-4" data-testid="report-tab">
	<!-- THE HEADER CARD. THE TITLE WAS WRITTEN BY AN AGENT: PLAIN TEXT ONLY -->
	<div
		class="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-xl border border-line bg-surface p-4 shadow-[var(--elev-1)] max-sm:p-3.5"
	>
		<div class="flex min-w-0 flex-col gap-1">
			<h2 class="text-lg font-semibold [overflow-wrap:anywhere] text-ink">{report.title}</h2>
			<p
				class="text-xs font-medium text-muted [font-variant-numeric:tabular-nums]"
				data-testid="report-facts"
			>
				{facts}
			</p>
		</div>
		<div class="flex items-center gap-2 max-sm:w-full">
			<Button
				variant="primary"
				href={report.pdf}
				download
				class="max-sm:flex-1"
				data-testid="report-download"
			>
				<Download size={20} aria-hidden="true" />
				Download PDF
			</Button>
			{#if env.canWrite}
				<Button
					variant="ghost"
					tone="danger"
					iconOnly
					aria-label="Remove the report"
					loading={removing}
					onclick={remove}
					data-testid="report-remove"
				>
					<Trash2 size={20} aria-hidden="true" />
				</Button>
			{/if}
		</div>
	</div>

	{#if removeError}
		<Notice tone="danger">{removeError}</Notice>
	{/if}

	<!-- THE PAGES. EACH IS AN A4 PICTURE THE BRIDGE MADE WHEN IT PRINTED THE PDF; 820 PX IS THE WIDTH AN A4 PAGE READS AT ON A WIDE SCREEN -->
	<ol class="mx-auto flex w-full max-w-[820px] flex-col gap-4">
		<!-- A page is keyed by its picture address, which is its own; a page with no picture by its place -->
		{#each report.pageImages as image, i (image ?? `missing-${i}`)}
			<li
				class="aspect-[210/297] overflow-hidden rounded-xl border border-line bg-raised shadow-[var(--elev-1)]"
			>
				{#if image && !failed[image]}
					<img
						src={image}
						alt={`Page ${i + 1} of ${report.pages}`}
						loading="lazy"
						class="size-full object-contain"
						onerror={() => (failed[image] = true)}
					/>
				{:else}
					<span
						class="flex size-full flex-col items-center justify-center gap-2 p-4 text-center text-sm text-muted"
					>
						<ImageOff size={28} aria-hidden="true" />
						Picture missing
					</span>
				{/if}
			</li>
		{/each}
	</ol>
</div>
