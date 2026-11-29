<script lang="ts">
	// IMPORTED DEP-TYPES
	import type { PageProps } from './$types';
	// IMPORTED DEP-MODULES
	import { invalidateAll } from '$app/navigation';
	// IMPORTED MODULES
	import { connectHref } from '#lib/connect/hrefs.js';
	import { tabStatuses } from '#lib/connect/tabStatus.js';
	import { connectionName } from '#lib/shared/orgConnection.js';
	import { ROLE_LABEL } from '#lib/shared/roles.js';
	// IMPORTED DEP-COMPONENTS
	import Check from '@lucide/svelte/icons/check';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	// IMPORTED COMPONENTS
	import AgentSetupCard from '#lib/board/connect/AgentSetupCard.svelte';
	import BridgeCommandsCard from '#lib/board/connect/BridgeCommandsCard.svelte';
	import BrowserAboutCard from '#lib/board/connect/BrowserAboutCard.svelte';
	import ConnectedAppsCard from '#lib/board/connect/ConnectedAppsCard.svelte';
	import ConnectTabs from '#lib/board/connect/ConnectTabs.svelte';
	import EditorAboutCards from '#lib/board/connect/EditorAboutCards.svelte';
	import EditorLiveCard from '#lib/board/connect/EditorLiveCard.svelte';
	import EditorSetupCard from '#lib/board/connect/EditorSetupCard.svelte';
	import SkillsChangelog from '#lib/board/connect/SkillsChangelog.svelte';
	import SkillsGrid from '#lib/board/connect/SkillsGrid.svelte';
	import SkillsInstallCard from '#lib/board/connect/SkillsInstallCard.svelte';
	import SnippetsCard from '#lib/board/connect/SnippetsCard.svelte';
	import TokenCard from '#lib/board/connect/TokenCard.svelte';
	import OrgTile from '#lib/board/OrgTile.svelte';
	import Button from '#lib/ui/Button.svelte';
	import Card from '#lib/ui/Card.svelte';
	import EmptyState from '#lib/ui/EmptyState.svelte';
	import ErrorState from '#lib/ui/ErrorState.svelte';
	import PageFrame from '#lib/ui/PageFrame.svelte';
	import PageHeader from '#lib/ui/PageHeader.svelte';
	import Popover from '#lib/ui/Popover.svelte';

	// -- REQUIRED PROPS -- //

	let { data, form }: PageProps = $props();

	// -- STATES -- //

	let picking = $state(false);

	// -- REACTIVE STATES -- //

	const created = $derived(form && 'created' in form ? (form.created ?? null) : null);
	const message = $derived(form && 'message' in form && form.message ? String(form.message) : null);
	// Setting up the editor status has an agent sign a tool in, which needs the Manage permission
	const canSetUp = $derived((data.caps as string[]).includes('manage'));
	const org = $derived(data.org);
	const status = $derived(
		tabStatuses({
			connections: data.connections.length,
			skillsVersion: data.skills?.bundle.version ?? null,
			signIn: data.editor?.signIn ?? null
		})
	);
</script>

<svelte:head><title>Connect a tool</title></svelte:head>

<PageFrame class="flex flex-col gap-6 pb-12">
	<PageHeader
		title="Connect a tool"
		context="Pick the tool you work in. Once it is connected, Continue with on an item starts it. Your usual tool is set in Your settings."
		class="mb-0!"
	>
		{#snippet actions()}
			{#if data.tab !== 'skills' && org && data.orgs.length > 1}
				<!-- A TOOL CONNECTS TO ONE ORGANISATION, SO WHICH ONE IS ALWAYS SAID, WITH A MENU TO PICK ANOTHER. THE SKILLS BELONG TO NONE -->
				<div class="flex items-center gap-2" data-testid="connect-org">
					<span class="text-sm text-muted max-sm:hidden">Connecting to</span>
					<Popover bind:open={picking} placement="bottom-end" role="dialog" label="Organisation">
						{#snippet trigger({ props, toggle })}
							<Button variant="secondary" onclick={toggle} {...props}>
								<OrgTile name={org!.name} logo={org!.logo} palette={org!.palette} size={20} />
								<span class="max-w-[14rem] truncate">{org!.name}</span>
								<ChevronDown size={16} class="text-muted" />
							</Button>
						{/snippet}
						{#snippet children({ close })}
							<ul class="min-w-64 p-1">
								{#each data.orgs as o (o.id)}
									<li>
										<a
											href={connectHref(o.slug, data.tab)}
											onclick={close}
											aria-current={o.id === org!.id ? 'true' : undefined}
											class="flex min-h-10 items-center gap-2.5 rounded-md px-2.5 text-sm text-ink hover:bg-raised"
										>
											<OrgTile name={o.name} logo={o.logo} palette={o.palette} />
											<span class="truncate">{o.name}</span>
											{#if o.id === org!.id}<Check
													size={16}
													class="ml-auto shrink-0 text-accent-text"
												/>{/if}
										</a>
									</li>
								{/each}
							</ul>
						{/snippet}
					</Popover>
				</div>
			{/if}
		{/snippet}
	</PageHeader>

	<!-- SECTIONS OF THIS PAGE, THEN THE PERSON'S OWN SETUP. THE TAB CARDS COME FIRST: WHERE YOU ARE AND WHERE YOU CAN GO -->
	<ConnectTabs tab={data.tab} org={org?.slug ?? null} {status} />

	{#if data.tab === 'skills'}
		<!-- SYSTEM SKILLS: THE FLOW SKILLS THE PRODUCT SHIPS, ONE VERSIONED BUNDLE -->
		{#if !data.skills}
			<Card padded={false} data-testid="skills-error"
				><ErrorState
					title="The skills did not load"
					message="The skills bundle could not be read on the server. Try again in a minute, or tell an administrator."
					onretry={() => invalidateAll()}
				/></Card
			>
		{:else}
			<div class="flex min-w-0 flex-col gap-6">
				<SkillsInstallCard
					bundle={data.skills.bundle}
					count={data.skills.skills.length}
					brief={data.skills.brief}
					bundleUrl={data.skills.bundleUrl}
				/>
				<SkillsGrid skills={data.skills.skills} />
				<SkillsChangelog changelog={data.skills.changelog} />
			</div>
		{/if}
	{:else if !org}
		<Card padded={false}
			><EmptyState
				kind="org"
				title="Create an organisation first"
				text="Tools connect to one organisation. Create or join one, then come back here."
			>
				{#snippet action()}<Button href="/" variant="primary">Go to your organisations</Button
					>{/snippet}
			</EmptyState></Card
		>
	{:else if data.tab === 'bridge'}
		<!-- BRIDGE: THE SAME SHAPE AS TOOLS AND TOKENS. HOW TO SET IT UP ON THE LEFT, HOW IT STANDS ON THE RIGHT, THEN EVERY COMMAND -->
		<!-- BOTH COLUMNS END ON ONE LINE: THE LAST CARD OF EACH GROWS TO MEET THE TALLER ONE, SO NO GAP OPENS ABOVE THE COMMANDS -->
		<div class="grid gap-6 lg:grid-cols-3">
			<div
				class="stagger flex min-w-0 flex-col gap-6 lg:col-span-2 lg:[&>[data-card]:last-child]:flex-1"
			>
				<EditorSetupCard
					brief={data.editor?.brief ?? ''}
					{canSetUp}
					signedIn={data.editor?.signIn?.state === 'signed-in'}
					commandsHref="#bridge-commands"
				/>
			</div>
			<aside
				class="stagger flex min-w-0 flex-col gap-6 lg:[&>[data-card]:last-child]:flex-1"
				aria-label="Bridge sign in and what it writes"
			>
				<EditorLiveCard
					person={data.editor?.person ?? ''}
					orgName={org.name}
					orgSlug={org.slug}
					server={data.baseUrl}
					roleLabel={ROLE_LABEL[org.role]}
					{canSetUp}
					signIn={data.editor?.signIn ?? null}
				/>
				<EditorAboutCards />
			</aside>
			<!-- THE AFB BROWSER ACROSS THE FULL WIDTH, BETWEEN THE SETUP AND THE COMMANDS -->
			<div class="stagger min-w-0 lg:col-span-3">
				<BrowserAboutCard commandsHref="#bridge-commands" />
			</div>
			<!-- THE CARD GROWS WITH ITS LIST: NO HEIGHT LIMIT, THE PAGE SCROLLS -->
			<div id="bridge-commands" class="stagger min-w-0 scroll-mt-6 lg:col-span-3">
				<BridgeCommandsCard server={data.baseUrl} orgSlug={org.slug} orgName={org.name} />
			</div>
		</div>
	{:else}
		<!-- TOOLS AND TOKENS: TWO ROWS, EACH A WAY IN WITH WHAT GOES WITH IT BESIDE IT. THE CARDS OF A ROW SHARE ITS HEIGHT, SO NO COLUMN ENDS EARLY -->
		<div class="stagger grid gap-6 lg:grid-cols-3 [&>*]:min-w-0">
			<div class="flex lg:col-span-2 [&>[data-card]]:flex-1">
				<AgentSetupCard setup={data.agentSetup} slug={org.slug} />
			</div>
			<div class="flex [&>[data-card]]:flex-1">
				<ConnectedAppsCard
					connections={data.connections}
					orgSlug={org.slug}
					orgName={org.name}
					ownAddress={data.ownAddress}
				/>
			</div>
			<div class="flex lg:col-span-2 [&>[data-card]]:flex-1">
				<SnippetsCard
					snippets={data.snippets}
					orgName={org.name}
					address={data.ownAddress}
					connection={connectionName(org.slug)}
					prefix={data.prefix}
				/>
			</div>
			<div class="flex [&>[data-card]]:flex-1">
				<TokenCard
					orgSlug={org.slug}
					orgName={org.name}
					roleLabel={ROLE_LABEL[org.role]}
					address={data.ownAddress}
					caps={data.caps as string[]}
					{created}
					{message}
				/>
			</div>
		</div>
	{/if}
</PageFrame>
