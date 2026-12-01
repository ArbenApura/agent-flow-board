<script lang="ts">
	// IMPORTED TYPES
	import type { ReportThemeInput, ThemePair } from '#lib/report/theme.js';
	// IMPORTED ENVS
	import { invalidate } from '$app/navigation';
	// IMPORTED DEP-MODULES
	import { untrack } from 'svelte';
	// IMPORTED MODULES
	import { parseReportTheme, themePairs } from '#lib/report/theme.js';
	import { ApiError, api, newKey, upload } from '#lib/board/api.js';
	import { canon, createFollower } from '#lib/settings/follow.js';
	import { toast } from '#lib/ui/toast.svelte.js';
	// IMPORTED DEP-COMPONENTS
	import Palette from '@lucide/svelte/icons/palette';
	// IMPORTED COMPONENTS
	import ColorPanel from '#lib/settings/ColorPanel.svelte';
	import Section from '#lib/settings/Section.svelte';
	import Button from '#lib/ui/Button.svelte';
	import Checkbox from '#lib/ui/Checkbox.svelte';
	import ErrorState from '#lib/ui/ErrorState.svelte';
	import FilePicker from '#lib/ui/FilePicker.svelte';
	import Notice from '#lib/ui/Notice.svelte';
	import Popover from '#lib/ui/Popover.svelte';
	import ResponsiveModal from '#lib/ui/ResponsiveModal.svelte';
	import SegmentedControl from '#lib/ui/SegmentedControl.svelte';
	import SelectField from '#lib/ui/SelectField.svelte';
	import Skeleton from '#lib/ui/Skeleton.svelte';
	import Switch from '#lib/ui/Switch.svelte';
	import TextField from '#lib/ui/TextField.svelte';

	// -- REQUIRED PROPS -- //

	let {
		org,
		projectKey,
		data,
		versions
	}: {
		org: string;
		projectKey: string;
		/** The theme as the board answers it; null while its tab is not open. Its strings were written by people. */
		data: {
			version: number | null;
			theme: ReportThemeInput | null;
			starter: ReportThemeInput | null;
			canManage: boolean;
			assets: { id: string; kind: 'logo' | 'font'; mime: string; name: string; size: number }[];
		} | null;
		versions: {
			version: number;
			name: unknown;
			by: string | null;
			at: string | Date;
			inUse: boolean;
		}[];
	} = $props();

	// -- TYPES -- //

	type ColourKey = 'primary' | 'accent' | 'ink' | 'tint' | 'line' | 'warn' | 'danger';
	type Role = 'heading' | 'body';

	// -- CONSTANTS -- //

	const COLOURS: { key: ColourKey; label: string }[] = [
		{ key: 'primary', label: 'Main colour' },
		{ key: 'accent', label: 'Second colour' },
		{ key: 'ink', label: 'Text' },
		{ key: 'tint', label: 'Light background' },
		{ key: 'line', label: 'Lines' },
		{ key: 'warn', label: 'Warning' },
		{ key: 'danger', label: 'Danger' }
	];
	const WEIGHTS = [300, 400, 500, 600, 700, 800, 900].map((w) => ({
		value: String(w),
		label: String(w)
	}));
	const HEX = /^#[0-9a-fA-F]{6}$/;

	// -- STATES -- //

	/** The theme being edited, or null when the project has none and nobody started one. */
	let form = $state<ReportThemeInput | null>(null);
	let adjust = $state(false);
	let saving = $state(false);
	let saved = $state(false);
	let error = $state('');
	let uploading = $state(false);
	let previewHtml = $state('');
	let previewState = $state<'idle' | 'loading' | 'failed'>('idle');
	let frameWidth = $state(0);
	/** Which colour's picker is open. */
	let openColour = $state<Record<ColourKey, boolean>>({
		primary: false,
		accent: false,
		ink: false,
		tint: false,
		line: false,
		warn: false,
		danger: false
	});
	let restoreOpen = $state(false);
	/** Kept while the dialog closes, so its words do not vanish during the transition. */
	let restoreVersion = $state<number | null>(null);
	let restoring = $state(false);
	/** The colour pairs of the last complete theme, shown while the theme is being changed. */
	let lastPairs = $state<ThemePair[]>([]);
	/** The preview request on its way, so a newer one (a change or Retry) cancels it. */
	let previewCtrl: AbortController | null = null;

	// -- REACTIVE STATES -- //

	const can = $derived(Boolean(data?.canManage));
	const fonts = $derived((data?.assets ?? []).filter((a) => a.kind === 'font'));
	const logos = $derived((data?.assets ?? []).filter((a) => a.kind === 'logo'));
	// Compared in a fixed key order, so a value set back to what was saved is not an unsaved change (code critic, MEDIUM 4)
	const dirty = $derived(form !== null && canon(form) !== canon(data?.theme ?? null));
	/** The theme as the board would read it, or what keeps it from being complete yet (a colour being typed, a font with no file). */
	const parsed = $derived.by(
		():
			| { ok: true; theme: ReturnType<typeof parseReportTheme> }
			| { ok: false; reason: string }
			| null => {
			if (!form) return null;
			try {
				return { ok: true, theme: parseReportTheme(form) };
			} catch (e) {
				const first = (e as { issues?: { path: PropertyKey[]; message: string }[] }).issues?.[0];
				return {
					ok: false,
					reason: first
						? `${first.path.join('.')}: ${first.message}`
						: 'Something in the theme is not complete.'
				};
			}
		}
	);
	/** Every pair the template prints with its contrast; while the theme is not complete, the last complete one's pairs stay. */
	const pairs = $derived(parsed?.ok ? themePairs(parsed.theme) : lastPairs);
	const weak = $derived(pairs.filter((p) => !p.ok));
	const invalidColour = $derived(
		form
			? COLOURS.find(
					(c) => form?.colours[c.key] !== undefined && !HEX.test(form.colours[c.key] ?? '')
				)
			: undefined
	);
	// The preview page is drawn at its own width and scaled to the frame
	const scale = $derived(frameWidth > 0 ? frameWidth / 794 : 0.5);

	// -- REACTIVE STATEMENTS -- //

	// The form follows the saved theme whenever the page data is replaced. While the tab is closed there is no data, and
	// what was typed is kept, as the other sections keep theirs (code critic, MEDIUM 5)
	const follow = createFollower();
	$effect(() => {
		if (!data) return;
		follow('report-theme', data.theme ?? null, (v) =>
			untrack(() => (form = v ? structuredClone(v) : null))
		);
	});

	// The last complete theme's pairs stay on screen while a colour is being typed
	$effect(() => {
		if (parsed?.ok) {
			const now = themePairs(parsed.theme);
			untrack(() => (lastPairs = now));
		}
	});

	// The preview is asked for 400 ms after the last change; a newer change cancels the request still on its way. An
	// incomplete theme is not sent: the last preview stays and says what is missing (code critic, HIGH 2)
	$effect(() => {
		if (!data) return;
		if (parsed && !parsed.ok) return;
		const theme = parsed?.ok ? (form as ReportThemeInput) : null;
		const withAdjust = adjust;
		const ctrl = new AbortController();
		const timer = setTimeout(() => loadPreview(theme, withAdjust, ctrl), 400);
		return () => {
			clearTimeout(timer);
			ctrl.abort();
		};
	});

	// -- FUNCTIONS -- //

	async function loadPreview(
		theme: ReportThemeInput | null,
		withAdjust: boolean,
		ctrl: AbortController
	) {
		previewCtrl?.abort();
		previewCtrl = ctrl;
		previewState = 'loading';
		try {
			const res = await fetch(`/api/v1/orgs/${org}/projects/${projectKey}/report-theme/preview`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ ...(theme ? { theme, adjust: withAdjust } : {}), inline: true }),
				signal: ctrl.signal
			});
			if (!res.ok) throw new Error('The preview was refused.');
			previewHtml = ((await res.json()) as { html: string }).html;
			previewState = 'idle';
		} catch {
			if (ctrl.signal.aborted) return;
			previewState = 'failed';
		}
	}

	function retryPreview() {
		loadPreview(parsed?.ok ? (form as ReportThemeInput) : null, adjust, new AbortController());
	}

	function start() {
		if (data?.starter) form = structuredClone(data.starter);
	}

	function setColour(key: ColourKey, value: string) {
		if (!form) return;
		const v = value.trim().toLowerCase();
		const next = { ...form.colours, [key]: v };
		// Warning and Danger may be left empty: the board's own are used then (code critic, HIGH 1)
		if (!v && (key === 'warn' || key === 'danger')) delete next[key];
		form.colours = next;
		saved = false;
	}

	function fontOf(role: Role) {
		return form?.fonts?.[role];
	}

	function setFont(role: Role, patch: { family?: string; weight?: number; assets?: string[] }) {
		if (!form) return;
		const now = form.fonts?.[role] ?? {
			family: '',
			weight: role === 'heading' ? 700 : 400,
			assets: []
		};
		const next = { ...now, ...patch };
		const fontsNow = { ...form.fonts };
		// A font with no name and no files is no font: the board's own is used
		if (!next.family && !next.assets?.length) delete fontsNow[role];
		else fontsNow[role] = next;
		form.fonts = fontsNow;
	}

	function toggleFontFile(role: Role, id: string, on: boolean) {
		const have = fontOf(role)?.assets ?? [];
		setFont(role, { assets: on ? [...have, id] : have.filter((x) => x !== id) });
	}

	async function uploadFiles(kind: 'logo' | 'font', files: File[]) {
		uploading = true;
		try {
			for (const file of files) {
				await upload(org, `/projects/${projectKey}/report-assets`, file, {
					kind,
					name: file.name.slice(0, 120)
				});
			}
			toast.success(files.length === 1 ? 'File uploaded.' : `${files.length} files uploaded.`);
			await invalidate('afb:settings');
		} catch (e) {
			toast.error(e instanceof ApiError ? e.message : 'The file was not uploaded.');
		} finally {
			uploading = false;
		}
	}

	async function save() {
		if (!form) return;
		saving = true;
		error = '';
		try {
			const done = await api<{ version: number; changed: string[] }>(
				org,
				`/projects/${projectKey}/report-theme`,
				{
					method: 'PUT',
					body: { theme: form, adjust },
					key: newKey()
				}
			);
			toast.success(`Theme saved as version ${done.version}.`);
			for (const line of done.changed) toast.info(line);
			await invalidate('afb:settings');
			saved = true;
		} catch (e) {
			// The form keeps every value, so nothing typed is lost
			error = e instanceof ApiError ? e.message : 'The theme was not saved.';
		} finally {
			saving = false;
		}
	}

	function askRestore(version: number) {
		restoreVersion = version;
		restoreOpen = true;
	}

	async function restore() {
		if (restoreVersion === null) return;
		restoring = true;
		try {
			await api(org, `/projects/${projectKey}/report-theme/restore`, {
				method: 'POST',
				body: { version: restoreVersion },
				key: newKey()
			});
			toast.success(`Version ${restoreVersion} is in use again.`);
			restoreOpen = false;
			await invalidate('afb:settings');
		} catch (e) {
			toast.error(e instanceof ApiError ? e.message : 'That version was not put back.');
		} finally {
			restoring = false;
		}
	}

	const dateOf = (at: string | Date) =>
		new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
</script>

<!-- THE REPORT THEME OF A PROJECT (AFB-20261201-0048): ONE SECTION THAT SAVES THE WHOLE THEME AS ONE VERSION, WITH A LIVE PREVIEW -->
<Section
	id="report-theme"
	icon={Palette}
	title="Report theme"
	text="The colours, fonts and logo every report of this project prints in."
	{dirty}
	blocked={Boolean(invalidColour) || (weak.length > 0 && !adjust)}
	{saving}
	{saved}
	error={invalidColour
		? `${invalidColour.label} is not a six digit colour.`
		: weak.length && !adjust
			? `${weak.length} colour ${weak.length === 1 ? 'pair is' : 'pairs are'} too hard to read. Change them, or let the board adjust them.`
			: error}
	readonly={!can}
	saveLabel="Save theme"
	onsave={form ? save : undefined}
>
	{#if !data}
		<div data-testid="report-theme-loading"><Skeleton variant="row" lines={6} /></div>
	{:else}
		{#if !can}
			<p class="text-sm text-muted" data-testid="report-theme-readonly">
				Only project admins can change the report theme.
			</p>
		{/if}

		<div class="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_40%]">
			<!-- THE PREVIEW: FIRST ON A PHONE, ON THE RIGHT AND STICKY ON A WIDE SCREEN -->
			<div
				class="flex flex-col gap-2 lg:sticky lg:top-4 lg:order-2 lg:self-start"
				data-testid="report-theme-preview"
			>
				<h3 class="text-sm font-semibold text-ink">Preview</h3>
				{#if parsed && !parsed.ok}
					<!-- AN INCOMPLETE THEME KEEPS THE LAST PREVIEW AND SAYS WHAT IS MISSING -->
					<p class="text-xs text-muted" data-testid="report-theme-incomplete">
						The preview waits until the theme is complete ({parsed.reason}).
					</p>
				{/if}
				<div
					class="relative aspect-[210/297] w-full overflow-hidden rounded-xl border border-line bg-raised"
					bind:clientWidth={frameWidth}
				>
					{#if previewState === 'failed' && !previewHtml}
						<div class="absolute inset-0 flex items-center justify-center bg-surface">
							<ErrorState
								title="The preview could not be made"
								message="The theme is kept as it is. Try the preview again."
								onretry={retryPreview}
							/>
						</div>
					{:else if previewHtml}
						<!-- THE PAGE IS DRAWN AT A4 WIDTH AND SCALED TO THE FRAME: A RUNTIME SCALE. IT RUNS NO SCRIPT AND HAS NO ORIGIN -->
						<iframe
							title="A sample report in this theme"
							sandbox=""
							srcdoc={previewHtml}
							class="absolute top-0 left-0 h-[1123px] w-[794px] origin-top-left border-0 bg-surface"
							style="transform: scale({scale});"
						></iframe>
						{#if previewState === 'failed'}
							<!-- A FAILED REFRESH KEEPS THE LAST GOOD PAGE AND OFFERS ANOTHER TRY -->
							<div
								class="absolute inset-x-2 bottom-2 flex items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-xs text-muted"
							>
								<span>The preview could not be refreshed.</span>
								<Button size="sm" onclick={retryPreview}>Try again</Button>
							</div>
						{/if}
					{:else}
						<div class="p-4"><Skeleton lines={8} /></div>
					{/if}
				</div>
			</div>

			<div class="flex min-w-0 flex-col gap-6 lg:order-1">
				{#if !form}
					<!-- NO THEME YET: THE ORGANISATION'S LOOK, AND ONE WAY TO START -->
					<Notice tone="info" data-testid="report-theme-none">
						<div class="flex flex-col gap-3">
							<span>This project uses the organisation colour and logo.</span>
							{#if can}
								<div>
									<Button variant="primary" onclick={start} data-testid="report-theme-start"
										>Create a theme from this look</Button
									>
								</div>
							{/if}
						</div>
					</Notice>
				{:else}
					<!-- COLOURS -->
					<fieldset class="flex flex-col gap-3" disabled={!can}>
						<legend class="mb-1 text-sm font-semibold text-ink">Colours</legend>
						<TextField label="Theme name" bind:value={form.name} disabled={!can} class="text-sm" />
						<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
							{#each COLOURS as c (c.key)}
								<div class="flex items-end gap-2">
									<Popover
										bind:open={openColour[c.key]}
										label={`Pick the ${c.label.toLowerCase()}`}
										class="p-3"
									>
										{#snippet trigger({ props, toggle })}
											<button
												{...props}
												type="button"
												aria-label={`Pick the ${c.label.toLowerCase()}`}
												disabled={!can}
												onclick={toggle}
												class="relative size-11 shrink-0 cursor-pointer rounded-lg border border-line bg-surface p-1 disabled:cursor-not-allowed disabled:opacity-50"
											>
												{#if HEX.test(form?.colours[c.key] ?? '')}
													<!-- DYNAMIC RUNTIME COLOUR OF THE THEME -->
													<span
														class="block size-full rounded-md"
														style="background:{form?.colours[c.key]}"
													></span>
												{:else}
													<!-- NO COLOUR OF ITS OWN YET: AN EMPTY SWATCH, NEVER ANOTHER COLOUR THAT COULD BE READ AS CHOSEN -->
													<span class="block size-full rounded-md border border-dashed border-line"
													></span>
												{/if}
											</button>
										{/snippet}
										<ColorPanel
											value={form.colours[c.key] ?? form.colours.primary}
											onchange={(hex) => setColour(c.key, hex)}
										/>
									</Popover>
									<TextField
										label={c.label}
										value={form.colours[c.key] ?? ''}
										oninput={(e) => setColour(c.key, e.currentTarget.value)}
										placeholder={c.key === 'warn' || c.key === 'danger' ? 'The board’s own' : ''}
										disabled={!can}
										class="min-w-0 flex-1 text-sm"
										data-testid={`theme-colour-${c.key}`}
									/>
								</div>
							{/each}
						</div>
						<!-- EVERY PAIR THE TEMPLATE PRINTS, WITH ITS CONTRAST -->
						<ul
							class="flex flex-col gap-1 text-xs [font-variant-numeric:tabular-nums]"
							data-testid="theme-pairs"
						>
							{#each pairs as pair (pair.name)}
								<li class={pair.ok ? 'text-muted' : 'font-medium text-danger'}>
									{pair.name}: {pair.ratio} : 1{pair.ok ? '' : `, below ${pair.min} : 1`}
								</li>
							{/each}
						</ul>
						<Checkbox
							label="Adjust colours that are too light or too dark to read"
							hint="The board moves only their lightness, so the hue stays."
							bind:checked={adjust}
							disabled={!can}
						/>
					</fieldset>

					<!-- FONTS -->
					<fieldset class="flex flex-col gap-3" disabled={!can}>
						<legend class="mb-1 text-sm font-semibold text-ink">Fonts</legend>
						{#each ['heading', 'body'] as const as role (role)}
							<div class="flex flex-col gap-2 rounded-lg border border-line p-3">
								<div class="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_10rem]">
									<TextField
										label={role === 'heading'
											? 'Which font do headings use?'
											: 'Which font does body text use?'}
										value={fontOf(role)?.family ?? ''}
										oninput={(e) => setFont(role, { family: e.currentTarget.value })}
										placeholder={role === 'heading'
											? 'Bricolage Grotesque (the board’s own)'
											: 'Poppins (the board’s own)'}
										disabled={!can}
										class="text-sm"
									/>
									<SelectField
										label="Weight"
										options={WEIGHTS}
										value={String(fontOf(role)?.weight ?? (role === 'heading' ? 700 : 400))}
										onchange={(v) => setFont(role, { weight: Number(v) })}
										disabled={!can}
									/>
								</div>
								{#if fonts.length}
									<div class="flex flex-col gap-1">
										<span class="text-xs font-medium text-muted">Its font files</span>
										{#each fonts as f (f.id)}
											<Checkbox
												label={f.name}
												checked={(fontOf(role)?.assets ?? []).includes(f.id)}
												onchange={(e) => toggleFontFile(role, f.id, e.currentTarget.checked)}
												disabled={!can}
											/>
										{/each}
									</div>
								{/if}
							</div>
						{/each}
						{#if can}
							<FilePicker
								label="Upload font files"
								hint="WOFF2, WOFF, TTF or OTF, up to 2 MB each. Name the font above and tick its files."
								accept=".woff2,.woff,.ttf,.otf"
								multiple
								disabled={uploading}
								onfiles={(files) => uploadFiles('font', files)}
							/>
						{/if}
					</fieldset>

					<!-- LOGO -->
					<fieldset class="flex flex-col gap-3" disabled={!can}>
						<legend class="mb-1 text-sm font-semibold text-ink">Logo</legend>
						<SelectField
							label="Which logo do reports show?"
							options={[
								{ value: '', label: 'The project or organisation logo' },
								...logos.map((l) => ({ value: l.id, label: l.name }))
							]}
							value={form.logo?.asset ?? ''}
							onchange={(v) => {
								if (form)
									form.logo = v
										? {
												asset: v,
												maxHeightMm: form.logo?.maxHeightMm ?? 14,
												clearSpaceMm: form.logo?.clearSpaceMm ?? 4
											}
										: undefined;
							}}
							disabled={!can}
						/>
						{#if form.logo}
							<div class="grid grid-cols-2 gap-2">
								<TextField
									label="Height in mm"
									type="number"
									min="8"
									max="30"
									value={String(form.logo.maxHeightMm ?? 14)}
									oninput={(e) =>
										form?.logo && (form.logo.maxHeightMm = Number(e.currentTarget.value))}
									disabled={!can}
									class="text-sm"
								/>
								<TextField
									label="Clear space in mm"
									type="number"
									min="0"
									max="10"
									value={String(form.logo.clearSpaceMm ?? 4)}
									oninput={(e) =>
										form?.logo && (form.logo.clearSpaceMm = Number(e.currentTarget.value))}
									disabled={!can}
									class="text-sm"
								/>
							</div>
						{/if}
						{#if can}
							<FilePicker
								label="Upload a logo"
								hint="PNG, JPEG or WebP, up to 2 MB. It prints as it is, never recoloured or cut."
								accept="image/png,image/jpeg,image/webp"
								disabled={uploading}
								onfiles={(files) => uploadFiles('logo', files)}
							/>
						{/if}
					</fieldset>

					<!-- HEADER AND FOOTER -->
					<fieldset class="flex flex-col gap-3" disabled={!can}>
						<legend class="mb-1 text-sm font-semibold text-ink">Header and footer</legend>
						<SegmentedControl
							label="How does the top of the first page look?"
							options={[
								{ value: 'solid', label: 'Solid' },
								{ value: 'light-hero', label: 'Light' },
								{ value: 'minimal', label: 'Minimal' }
							]}
							value={form.header?.style ?? 'solid'}
							onchange={(v) =>
								form &&
								(form.header = {
									rule: form.header?.rule ?? 'none',
									style: v as 'solid' | 'light-hero' | 'minimal'
								})}
						/>
						<SelectField
							label="Which line runs under the header?"
							options={[
								{ value: 'none', label: 'None' },
								{ value: 'primary', label: 'The main colour' },
								{ value: 'gradient', label: 'From the main colour to the second' }
							]}
							value={form.header?.rule ?? 'none'}
							onchange={(v) =>
								form &&
								(form.header = {
									style: form.header?.style ?? 'solid',
									rule: v as 'none' | 'primary' | 'gradient'
								})}
							disabled={!can}
						/>
						<TextField
							label="Line under the title"
							value={form.footer?.byline ?? ''}
							oninput={(e) =>
								form && (form.footer = { ...form.footer, byline: e.currentTarget.value })}
							maxlength={80}
							disabled={!can}
							class="text-sm"
						/>
						<TextField
							label="Footer line"
							value={form.footer?.left ?? ''}
							oninput={(e) =>
								form && (form.footer = { ...form.footer, left: e.currentTarget.value })}
							maxlength={120}
							disabled={!can}
							class="text-sm"
						/>
						<Switch
							label="Show page numbers"
							checked={form.footer?.showPageNumber ?? true}
							onchange={(on) => form && (form.footer = { ...form.footer, showPageNumber: on })}
							disabled={!can}
						/>
						<Switch
							label="Stripe the rows of tables"
							checked={form.table?.zebra ?? false}
							onchange={(on) => form && (form.table = { ...form.table, zebra: on })}
							disabled={!can}
						/>
					</fieldset>
				{/if}

				<!-- VERSIONS -->
				{#if versions.length}
					<div class="flex flex-col gap-2" data-testid="report-theme-versions">
						<h3 class="text-sm font-semibold text-ink">Versions</h3>
						<ul class="flex flex-col divide-y divide-line rounded-lg border border-line">
							{#each versions as v (v.version)}
								<li
									class="flex min-h-11 flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
								>
									<span class="text-ink">
										Version {v.version}{v.by ? `, by ${v.by}` : ''}, {dateOf(v.at)}
									</span>
									{#if v.inUse}
										<span class="text-xs font-medium text-muted">In use</span>
									{:else if can}
										<button
											type="button"
											class="min-h-11 cursor-pointer text-sm text-accent-text hover:underline"
											onclick={() => askRestore(v.version)}>Use this version</button
										>
									{/if}
								</li>
							{/each}
						</ul>
					</div>
				{/if}
			</div>
		</div>
	{/if}
</Section>

<!-- PUTTING AN OLDER VERSION BACK IS ASKED FIRST, IN THE APP'S OWN DIALOG -->
<ResponsiveModal
	open={restoreOpen}
	onclose={() => (restoreOpen = false)}
	title={`Use version ${restoreVersion ?? ''}?`}
	busy={restoring}
	size="sm"
>
	<p class="text-[15px] leading-6">
		Reports built after this use version {restoreVersion ?? ''}. Reports already built keep their
		look.
		{#if dirty}The changes that are not saved yet are put aside.{/if}
	</p>
	{#snippet footer()}
		<Button onclick={() => (restoreOpen = false)} disabled={restoring}>Cancel</Button>
		<Button
			variant="primary"
			onclick={restore}
			loading={restoring}
			data-testid="report-theme-restore">Use version {restoreVersion ?? ''}</Button
		>
	{/snippet}
</ResponsiveModal>
