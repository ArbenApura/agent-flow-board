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
	import Trash2 from '@lucide/svelte/icons/trash-2';
	// IMPORTED COMPONENTS
	import ReportViewer from '#lib/board/pdf/ReportViewer.svelte';
	import Button from '#lib/ui/Button.svelte';
	import Notice from '#lib/ui/Notice.svelte';

	// -- REQUIRED PROPS -- //

	let { env, report }: { env: TabEnv; report: ReportView } = $props();

	// -- STATES -- //

	let removing = $state(false);
	let removeError = $state('');

	// -- REACTIVE STATES -- //

	const size = $derived(
		report.bytes < 1024
			? `${report.bytes} B`
			: report.bytes < 1_048_576
				? `${Math.round(report.bytes / 1024)} KB`
				: `${(report.bytes / 1_048_576).toFixed(1)} MB`
	);
	// A PDF made elsewhere and attached (AFB-20261201-0048) is only ever downloaded: no pages are drawn from it here
	const external = $derived(report.source === 'external');
	const facts = $derived(
		[
			`${external ? 'Attached' : 'Built'} ${ago(report.updatedAt)}${report.builtBy ? ` by ${report.builtBy}` : ''}`,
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

<!-- THE REPORT TAB OF A PLAN: ONE HEADER CARD WITH THE DOWNLOAD, THEN THE PAGES OF THE PDF IN THE REPORT VIEWER (AFB-20261128-1144, AFB-20261129-0009) -->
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

	<!-- A PDF MADE ELSEWHERE: THE ONE MUTED NOTE UNDER THE CARD, AND NO PAGES -->
	{#if external}
		<p class="text-sm text-muted" data-testid="report-external">
			Built outside the board. Download it to read it.
		</p>
	{:else if report.pages > 0 || report.pageImages.length > 0}
		<!-- THE PAGES. THE VIEWER DRAWS THE PDF ITSELF (ZOOM, PAN, PAGES, FIND, FULL SCREEN) AND SHOWS THE PAGE PICTURES THE BRIDGE MADE WHILE IT LOADS OR WHEN IT CANNOT READ THE FILE (AFB-20261129-0009) -->
		<ReportViewer pdf={report.pdf} pageImages={report.pageImages} pages={report.pages} />
	{/if}
</div>
