<script lang="ts">
	// IMPORTED DEP-COMPONENTS
	import AppWindow from '@lucide/svelte/icons/app-window';
	import Camera from '@lucide/svelte/icons/camera';
	import EyeOff from '@lucide/svelte/icons/eye-off';
	import Globe from '@lucide/svelte/icons/globe';
	import KeyRound from '@lucide/svelte/icons/key-round';
	import ShieldCheck from '@lucide/svelte/icons/shield-check';
	// IMPORTED COMPONENTS
	import Card from '#lib/ui/Card.svelte';

	// -- REQUIRED PROPS -- //

	let {
		commandsHref
	}: {
		/** Where the list of every bridge command is, for the pointer at the foot. */
		commandsHref: string;
	} = $props();

	// -- CONSTANTS -- //

	// How the AFB Browser works, from the bridge README. A command name is shown in mono beside its line
	const POINTS = [
		{
			icon: AppWindow,
			title: 'One browser, shared',
			text: 'Every agent session on this computer uses it, each on its own tabs. Your everyday browser and profile are never touched.'
		},
		{
			icon: Camera,
			title: 'What agents do with it',
			text: 'Open your running app, click through its states, read console and network errors, and capture the screens a plan changed for its Screens tab.'
		},
		{
			icon: EyeOff,
			title: 'No window unless you want one',
			text: 'It works in the background and never takes your keyboard.',
			command: 'browser window visible'
		},
		{
			icon: KeyRound,
			title: 'Your sign-ins stay',
			text: 'Sign in once per site in a plain window. The agent never types a password, token or code.',
			command: 'browser signin <url>'
		},
		{
			icon: ShieldCheck,
			title: 'Nothing private comes out',
			text: 'Cookies, storage and raw page code are not offered, and sign-in headers and passwords are removed from every output.'
		},
		{
			icon: Globe,
			title: 'Chrome or Chromium',
			text: 'Your installed Chrome with a profile of its own, or the bridge’s Chromium (about 320 MB), installed once.',
			command: 'browser start --yes'
		}
	] as const;
</script>

<!-- THE AFB BROWSER: WHAT IT IS AND HOW IT WORKS, ONE SHORT POINT EACH, WITH THE COMMAND BESIDE THE POINTS THAT HAVE ONE -->
<Card
	padded={false}
	data-testid="browser-about"
	icon={AppWindow}
	title="The AFB Browser"
	description="The browser your agents use to look at your app."
>
	<!-- A FULL-WIDTH CARD: THE POINTS SIT THREE ACROSS ON A WIDE SCREEN, TWO ON A TABLET, ONE ON A PHONE -->
	<ul class="grid grid-cols-1 gap-x-6 gap-y-5 p-4 max-sm:p-3.5 sm:grid-cols-2 xl:grid-cols-3">
		{#each POINTS as p (p.title)}
			{@const Icon = p.icon}
			<li class="flex min-w-0 gap-3">
				<Icon size={16} class="mt-0.5 shrink-0 text-muted" aria-hidden="true" />
				<span class="flex min-w-0 flex-col gap-0.5">
					<span class="text-sm font-medium text-ink">{p.title}</span>
					<span class="text-xs text-muted">{p.text}</span>
					{#if 'command' in p}
						<span
							class="block [scrollbar-width:none]! overflow-x-auto font-mono text-xs whitespace-nowrap text-ink [&::-webkit-scrollbar]:hidden"
							>agent-flow-board {p.command}</span
						>
					{/if}
				</span>
			</li>
		{/each}
	</ul>
	<p class="border-t border-line px-4 py-3 text-xs text-muted max-sm:px-3.5">
		Every browser command is in
		<a href={commandsHref} class="cursor-pointer font-medium text-accent-text hover:underline"
			>the list below</a
		>.
	</p>
</Card>
