<script lang="ts">
	// IMPORTED MODULES
	import { canonicalTool } from '#lib/shared/tool.js';
	import { cn } from '#lib/ui/cn.js';

	// -- REQUIRED PROPS -- //

	let {
		tool,
		size = 14,
		class: extra
	}: {
		/** The agent tool as a session names it, for example claude-code. */
		tool: string;
		/** The drawn size in pixels. */
		size?: number;
		class?: string;
	} = $props();

	// -- CONSTANTS -- //

	/** Which mark each tool family shows. A tool missing here keeps the plain dot. */
	const MARKS: Record<string, 'claude' | 'codex' | 'antigravity' | 'gemini'> = {
		'claude-code': 'claude',
		claude: 'claude',
		codex: 'codex',
		antigravity: 'antigravity',
		'google-antigravity': 'antigravity',
		gemini: 'gemini',
		'gemini-cli': 'gemini'
	};

	// Every badge on a page draws its own copy, so the mask, filter and gradient ids are made unique per copy
	const uid = $props.id();

	// -- REACTIVE STATES -- //

	const mark = $derived(MARKS[canonicalTool(tool)]);
</script>

<!-- eslint-disable afb/no-literal-colours -- the Claude, Codex, Antigravity and Gemini marks are shown in their own brand colours, as GoogleLogo.svelte is -->
<!-- THE TOOL'S OWN MARK ON A TRANSPARENT GROUND, OR A STILL DOT FOR A TOOL WITHOUT ONE -->
{#if mark === 'claude'}
	<svg
		viewBox="0 0 600 600"
		width={size}
		height={size}
		fill="none"
		class={cn('shrink-0', extra)}
		aria-hidden="true"
	>
		<path
			fill="#D97757"
			d="M119 398.8 236.3 333l2-5.8-2-3.1h-5.7l-19.6-1.2-67-1.9-58.2-2.4-56.3-3-14.2-3L2 295l1.4-8.8 11.9-8 17 1.5 37.8 2.6 56.6 3.9 41 2.4 61 6.3h9.6l1.4-3.9-3.3-2.4-2.6-2.4-58.6-39.7-63.4-42-33.2-24.1-18-12.3-9-11.4-4-25 16.3-18 22 1.4 5.5 1.5 22.2 17.1 47.4 36.7 62 45.6 9 7.5 3.6-2.6.4-1.8-4-6.8-33.7-60.8-36-62L146.5 64l-4.2-15.4a75 75 0 0 1-2.6-18l18.6-25.3L168.4 2l24.8 3.3 10.4 9L219 49.7l25 55.4 38.6 75.3 11.3 22.4 6 20.7 2.3 6.3h4V226l3-42.5 6-52.1 5.7-67 2-19 9.3-22.6 18.6-12.2 14.5 7 11.9 17-1.7 11-7 46.1-14 72.2-9 48.3h5.3l6-6 24.4-32.5 41.1-51.4 18.1-20.3 21.2-22.5 13.6-10.8h25.6L519.7 97l-8.5 29-26.4 33.5-21.9 28.4-31.4 42.3-19.6 33.8 1.8 2.7 4.7-.4 71-15.1 38.3-7 45.7-7.8 20.7 9.6 2.3 9.9-8.2 20-48.9 12.1-57.4 11.5-85.4 20.2-1 .8 1.1 1.5 38.5 3.6 16.5.9h40.3l75 5.6 19.7 13 11.7 15.8-2 12.1-30.1 15.4-40.8-9.7-95.1-22.6-32.6-8.1h-4.5v2.7l27.1 26.5 49.9 45 62.3 58 3.2 14.3-8 11.4-8.5-1.2-54.8-41.3-21.1-18.5-47.9-40.4h-3.2v4.3l11 16.1 58.3 87.6 3 26.9-4.2 8.7-15 5.3-16.7-3-34-48-35.3-53.8L331 400l-3.5 2-16.8 180.4-7.8 9.3-18.1 6.9-15.1-11.5-8-18.5 8-36.7 9.6-48 7.9-38 7-47.2 4.3-15.7-.3-1-3.4.4-35.7 48.9-54.2 73.2-42.9 46-10.2 4-17.8-9.2 1.6-16.5 10-14.6 59.3-75.5 35.8-46.8 23.1-27-.1-4h-1.4L104.6 463.4l-28 3.6-12.1-11.3 1.5-18.6 5.7-6 47.4-32.6-.2.1z"
		/>
	</svg>
{:else if mark === 'codex'}
	<svg
		viewBox="0 0 600 600"
		width={size}
		height={size}
		fill="none"
		class={cn('shrink-0', extra)}
		aria-hidden="true"
	>
		<defs>
			<linearGradient id="{uid}-a" x1="12" x2="12" y1="3" y2="21" gradientUnits="userSpaceOnUse">
				<stop stop-color="#B1A7FF" />
				<stop offset=".5" stop-color="#7A9DFF" />
				<stop offset="1" stop-color="#3941FF" />
			</linearGradient>
		</defs>
		<g transform="translate(-100 -100)scale(33.33333)">
			<path
				fill="url(#{uid}-a)"
				d="M9.064 3.344a4.6 4.6 0 0 1 2.285-.312q1.5.173 2.673 1.275.016.015.037.021a.1.1 0 0 0 .043 0 4.55 4.55 0 0 1 3.046.275l.047.022.116.057a4.58 4.58 0 0 1 2.188 2.399q.313.765.315 1.595a4.2 4.2 0 0 1-.134 1.223.12.12 0 0 0 .03.115q.89.91 1.183 2.17.433 2.138-.887 3.854l-.136.166a4.55 4.55 0 0 1-2.201 1.388.12.12 0 0 0-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838q-1.78-.009-3.157-1.302a.11.11 0 0 0-.105-.024c-.388.125-.78.143-1.204.138a4.44 4.44 0 0 1-1.945-.466 4.54 4.54 0 0 1-1.61-1.335c-.152-.202-.303-.392-.414-.617a6 6 0 0 1-.37-.961 4.6 4.6 0 0 1-.014-2.298.1.1 0 0 0 .006-.056.1.1 0 0 0-.027-.048 4.5 4.5 0 0 1-1.034-1.651 3.9 3.9 0 0 1-.251-1.192 5.2 5.2 0 0 1 .141-1.6Q3.659 7.92 5.086 6.97q.318-.212.601-.33a6 6 0 0 1 .646-.227.1.1 0 0 0 .065-.066 4.5 4.5 0 0 1 .829-1.615 4.54 4.54 0 0 1 1.837-1.388m3.482 10.565a.637.637 0 0 0 0 1.272h3.636a.637.637 0 1 0 0-1.272zM8.462 9.23a.637.637 0 0 0-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 1 0 1.095.649l1.454-2.455a.64.64 0 0 0 .005-.64z"
			/>
		</g>
	</svg>
{:else if mark === 'antigravity'}
	<svg
		viewBox="0 0 600 600"
		width={size}
		height={size}
		fill="none"
		class={cn('shrink-0', extra)}
		aria-hidden="true"
	>
		<!-- THE MASK IS THE ARCH SHAPE; ITS WHITE FILL ONLY MARKS WHAT SHOWS, THE GROUND STAYS TRANSPARENT -->
		<mask id="{uid}-a" width="618" height="579.4" x="0" y="23.6" maskUnits="userSpaceOnUse">
			<path
				fill="#fff"
				d="M543.8 563.8c33.5 25.1 83.7 8.4 37.7-37.7-138.2-134-108.9-502.5-280.6-502.5S158.5 392.1 20.4 526.1C-30 576.4 24.6 589 58 563.8c129.8-88 121.4-242.9 242.8-242.9s113 155 242.9 242.9"
			/>
		</mask>
		<g mask="url(#{uid}-a)">
			<g filter="url(#{uid}-b)">
				<path
					fill="#FFE432"
					d="M-25.5-101.2C-35.6-11.4 41.7 71.1 147.3 83.1S346.8 32 357-57.7 289.8-230 184.2-242-15.3-191-25.5-101.2"
				/>
			</g>
			<g filter="url(#{uid}-c)">
				<path
					fill="#FC413D"
					d="M381.7 192.3c26.5 114 142.3 184.4 258.7 157.3 116.5-27 189.4-141.3 163-255.2C776.8-19.6 661-90 544.5-63S355.3 78.4 381.7 192.3"
				/>
			</g>
			<g filter="url(#{uid}-d)">
				<path
					fill="#00B95C"
					d="M-311 268.7c33.4 117.6 184 177.8 336.3 134.5s248.6-173.7 215.2-291.3S56.5-66-95.8-22.6s-248.7 173.8-215.3 291.3"
				/>
			</g>
			<g filter="url(#{uid}-d)">
				<path
					fill="#00B95C"
					d="M-311 268.7c33.4 117.6 184 177.8 336.3 134.5s248.6-173.7 215.2-291.3S56.5-66-95.8-22.6s-248.7 173.8-215.3 291.3"
				/>
			</g>
			<g filter="url(#{uid}-f)">
				<path
					fill="#00B95C"
					d="M-190.2 366.2c83.8 85.6 228.2 80.2 322.4-12.1 94.3-92.3 102.7-236.5 18.9-322C67.3-53.7-77.1-48.3-171.3 44c-94.3 92.3-102.7 236.5-18.9 322"
				/>
			</g>
			<g filter="url(#{uid}-g)">
				<path
					fill="#3186FF"
					d="M248.3 689c26 112.1 134.6 182.6 242.5 157.6 108-25.1 174.3-136.3 148.3-248.3S504.5 415.7 396.6 440.8 222.3 577 248.3 689"
				/>
			</g>
			<g filter="url(#{uid}-h)">
				<path
					fill="#FBBC04"
					d="M64.3-206C9.8-84.6 69.4 60.4 197.5 117.9S473.5 123.5 528 2s-5-266.3-133.2-323.7-276-5.7-330.5 115.7"
				/>
			</g>
			<g filter="url(#{uid}-i)">
				<path
					fill="#3186FF"
					d="M-81.7 965.8C-213.6 914 12 487.8 68 345s208.4-216.6 340.3-164.8 288.4 337 232.3 479.9S50.3 1017.6-81.7 965.8"
				/>
			</g>
			<g filter="url(#{uid}-j)">
				<path
					fill="#749BFF"
					d="M717.7 435.4c-35.3 41.2-127.5 20.2-205.8-47-78.4-67.1-113.3-155-78-196.2s127.5-20.2 205.9 47c78.4 67.1 113.3 155 78 196.2"
				/>
			</g>
			<g filter="url(#{uid}-k)">
				<path
					fill="#FC413D"
					d="M454 225.5c145.3 98.3 312.6 104.8 373.7 14.5S820.6-3.2 675.3-101.5s-312.6-104.7-373.7-14.4 7.2 243.2 152.5 341.4"
				/>
			</g>
			<g filter="url(#{uid}-l)">
				<path
					fill="#FFEE48"
					d="M-22.9 65.7c-36 86.8-24.2 174.2 26.3 195.1S124 228.3 160 141.5s24.2-174.2-26.3-195.1S13.1-21.1-22.9 65.7"
				/>
			</g>
		</g>
		<defs>
			{#each [{ k: 'b', w: 495.9, h: 439.7, x: -82.2, y: -299.3, s: 27.9 }, { k: 'c', w: 972.5, h: 964.1, x: 106.3, y: -338.7, s: 135 }, { k: 'd', w: 1023.9, h: 912.9, x: -547.2, y: -266.1, s: 114.8 }, { k: 'f', w: 915.8, h: 914.9, x: -477.5, y: -258.3, s: 114.8 }, { k: 'g', w: 838.3, h: 852.2, x: 24.5, y: 217.6, s: 109.1 }, { k: 'h', w: 899.5, h: 881.9, x: -153.6, y: -542.9, s: 98.8 }, { k: 'i', w: 1127.8, h: 1163.1, x: -299, y: -12.9, s: 88.3 }, { k: 'j', w: 627.4, h: 601.4, x: 262.1, y: 13.1, s: 79 }, { k: 'k', w: 837.7, h: 750.2, x: 145.8, y: -313.1, s: 66.7 }, { k: 'l', w: 554.8, h: 653.8, x: -208.9, y: -223.3, s: 82.6 }] as f (f.k)}
				<filter
					id="{uid}-{f.k}"
					width={f.w}
					height={f.h}
					x={f.x}
					y={f.y}
					color-interpolation-filters="sRGB"
					filterUnits="userSpaceOnUse"
				>
					<feFlood flood-opacity="0" result="BackgroundImageFix" />
					<feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
					<feGaussianBlur stdDeviation={f.s} />
				</filter>
			{/each}
		</defs>
	</svg>
{:else if mark === 'gemini'}
	<svg
		viewBox="0 0 296 298"
		width={size}
		height={size}
		fill="none"
		class={cn('shrink-0', extra)}
		aria-hidden="true"
	>
		<!-- THE MASK IS THE FOUR POINTED STAR, FILLED WHITE SO THE DEFAULT LUMINANCE MASK SHOWS IT FULLY (THE SOURCE USED A BLUE FILL WITH MASK-TYPE ALPHA, WHICH SVELTE'S TYPES DO NOT KNOW); THE GROUND STAYS TRANSPARENT -->
		<mask id="{uid}-a" width="296" height="298" x="0" y="0" maskUnits="userSpaceOnUse">
			<path
				fill="#fff"
				d="M141.201 4.886c2.282-6.17 11.042-6.071 13.184.148l5.985 17.37a184.004 184.004 0 0 0 111.257 113.049l19.304 6.997c6.143 2.227 6.156 10.91.02 13.155l-19.35 7.082a184.001 184.001 0 0 0-109.495 109.385l-7.573 20.629c-2.241 6.105-10.869 6.121-13.133.025l-7.908-21.296a184 184 0 0 0-109.02-108.658l-19.698-7.239c-6.102-2.243-6.118-10.867-.025-13.132l20.083-7.467A183.998 183.998 0 0 0 133.291 26.28l7.91-21.394Z"
			/>
		</mask>
		<g mask="url(#{uid}-a)">
			<g filter="url(#{uid}-b)">
				<ellipse cx="163" cy="149" fill="#3689FF" rx="196" ry="159" />
			</g>
			<g filter="url(#{uid}-c)">
				<ellipse cx="33.5" cy="142.5" fill="#F6C013" rx="68.5" ry="72.5" />
			</g>
			<g filter="url(#{uid}-d)">
				<ellipse cx="19.5" cy="148.5" fill="#F6C013" rx="68.5" ry="72.5" />
			</g>
			<g filter="url(#{uid}-e)">
				<path fill="#FA4340" d="M194 10.5C172 82.5 65.5 134.333 22.5 135L144-66l50 76.5Z" />
			</g>
			<g filter="url(#{uid}-f)">
				<path fill="#FA4340" d="M190.5-12.5C168.5 59.5 62 111.333 19 112L140.5-89l50 76.5Z" />
			</g>
			<g filter="url(#{uid}-g)">
				<path fill="#14BB69" d="M194.5 279.5C172.5 207.5 66 155.667 23 155l121.5 201 50-76.5Z" />
			</g>
			<g filter="url(#{uid}-h)">
				<path fill="#14BB69" d="M196.5 320.5C174.5 248.5 68 196.667 25 196l121.5 201 50-76.5Z" />
			</g>
		</g>
		<defs>
			{#each [{ k: 'b', w: 464, h: 390, x: -69, y: -46, s: 18 }, { k: 'c', w: 265, h: 273, x: -99, y: 6, s: 32 }, { k: 'd', w: 265, h: 273, x: -113, y: 12, s: 32 }, { k: 'e', w: 299.5, h: 329, x: -41.5, y: -130, s: 32 }, { k: 'f', w: 299.5, h: 329, x: -45, y: -153, s: 32 }, { k: 'g', w: 299.5, h: 329, x: -41, y: 91, s: 32 }, { k: 'h', w: 299.5, h: 329, x: -39, y: 132, s: 32 }] as f (f.k)}
				<filter
					id="{uid}-{f.k}"
					width={f.w}
					height={f.h}
					x={f.x}
					y={f.y}
					color-interpolation-filters="sRGB"
					filterUnits="userSpaceOnUse"
				>
					<feFlood flood-opacity="0" result="BackgroundImageFix" />
					<feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
					<feGaussianBlur stdDeviation={f.s} />
				</filter>
			{/each}
		</defs>
	</svg>
{:else}
	<span class={cn('size-2 shrink-0 rounded-full bg-current', extra)} aria-hidden="true"></span>
{/if}
