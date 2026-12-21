<script setup lang="ts">
import { useId } from "vue";
import type { SetupStepKey } from "./onboarding";

// The same drawings fit the setup grid and the 64px empty-section tiles. Scope paint
// references to this instance since a card and its replacement can briefly coexist.
defineProps<{ kind: SetupStepKey; compact?: boolean }>();
const id = useId();
</script>

<template>
	<div class="scene relative isolate overflow-hidden rounded-4" :class="[kind, compact ? 'size-16' : 'h-24']" aria-hidden="true">
		<svg class="absolute inset-0 size-full" :viewBox="compact ? '0 -26 180 180' : '0 0 180 128'" fill="none" stroke-linecap="round" stroke-linejoin="round">
			<!-- Iris. The top book lifts as the middle one slides out. -->
			<g v-if="kind === 'instructions'" transform="translate(0 -5)">
				<defs>
					<linearGradient :id="`${id}-violet`" x1=".2" y1="0" x2=".45" y2="1">
						<stop stop-color="#9582fa" />
						<stop offset="1" stop-color="#5842b5" />
					</linearGradient>
					<linearGradient :id="`${id}-lilac`" x1=".2" y1="0" x2=".45" y2="1">
						<stop stop-color="#d2b6ff" />
						<stop offset="1" stop-color="#9367ec" />
					</linearGradient>
					<linearGradient :id="`${id}-bookmark`" x1=".2" y1="0" x2=".45" y2="1">
						<stop stop-color="#ffe1a2" />
						<stop offset="1" stop-color="#ffb541" />
					</linearGradient>
					<linearGradient :id="`${id}-indigo`" x1=".2" y1="0" x2=".45" y2="1">
						<stop stop-color="#8faaff" />
						<stop offset="1" stop-color="#536cde" />
					</linearGradient>
				</defs>
				<g class="paper piece origin-center pose:-translate-y-[3px] pose:rotate-[3deg]">
					<g transform="rotate(-4 90 70)">
						<g class="piece origin-bottom pose:scale-y-90">
							<rect x="29" y="88" width="123" height="28" rx="7" :fill="`url(#${id}-violet)`" stroke="#553baa" stroke-width="2" />
							<path d="M142 94H60a8 8 0 0 0 0 16h82q-4-7 0-16" fill="#fff9ee" />
							<path d="M61 102h74" stroke="#e2caf5" stroke-width="2" />
							<path d="M38 96v11m6-11v11" stroke="#e5d4ff" stroke-width="3" />
						</g>
						<g class="piece pose:translate-x-[9px]">
							<rect x="37" y="60" width="108" height="28" rx="6" :fill="`url(#${id}-indigo)`" stroke="#4553b1" stroke-width="2" />
							<path d="M44 66h73a8 8 0 0 1 0 16H44q4-8 0-16" fill="#fff9ff" />
							<path d="M48 74h65" stroke="#d3cef4" stroke-width="2" />
							<path d="M130 67v13m6-13v13" stroke="#c3d6ff" stroke-width="3" />
						</g>
						<g class="detail piece origin-bottom-left pose:-rotate-[5deg] pose:-translate-y-1">
							<g transform="rotate(-7 90 62)">
								<rect x="29" y="31" width="116" height="30" rx="7" :fill="`url(#${id}-lilac)`" stroke="#8351cd" stroke-width="2" />
								<path d="M138 37H64a9 9 0 0 0 0 18h74q-5-9 0-18" fill="#fffaf4" />
								<path d="M65 46h66" stroke="#e3c9f8" stroke-width="2" />
								<path d="M40 39v14m7-14v14" stroke="#f6dbff" stroke-width="3" />
								<path d="M90 47q0-3 5-3h20q-6 0-6 4v26l-10-7-9 7Z" :fill="`url(#${id}-bookmark)`" stroke="#ea9531" stroke-width="1.5" />
							</g>
						</g>
					</g>
				</g>
				<g class="piece origin-center pose:scale-110">
					<path transform="translate(34 26) scale(1.0)" d="M0-11Q1-1 10 0Q1 1 0 11Q-1 1-10 0Q-1-1 0-11" fill="#9664ee" />
					<path transform="translate(49 20) scale(0.5)" d="M0-11Q1-1 10 0Q1 1 0 11Q-1 1-10 0Q-1-1 0-11" fill="#53a5fd" />
					<path transform="translate(154 58) scale(0.7)" d="M0-11Q1-1 10 0Q1 1 0 11Q-1 1-10 0Q-1-1 0-11" fill="#8b66dc" />
				</g>
			</g>

			<!-- Cove. The center sheet clears the lip of the folder even at rest. -->
			<g v-else-if="kind === 'documents'" transform="translate(0 -5)">
				<defs>
					<linearGradient :id="`${id}-back`" x1=".2" x2=".45" y2="1">
						<stop stop-color="#59acff" />
						<stop offset="1" stop-color="#2764d7" />
					</linearGradient>
					<linearGradient :id="`${id}-front`" x1=".2" x2=".45" y2="1">
						<stop stop-color="#8edcff" />
						<stop offset="1" stop-color="#3b88f5" />
					</linearGradient>
				</defs>
				<g class="paper" transform="rotate(-5 90 80)">
					<path d="M28 103V46q0-10 10-10h30q5 0 10 6l4 5h60q9 0 9 10v49q0 11-11 11H39q-11 0-11-14Z" :fill="`url(#${id}-back)`" stroke="#346eca" stroke-width="1.5" />
					<g class="piece origin-bottom -rotate-12 pose:-translate-x-1 pose:-translate-y-1 pose:-rotate-[20deg]">
						<rect x="45" y="34" width="57" height="65" rx="6" fill="#fffdf7" stroke="#b3d2ee" />
						<rect x="51" y="42" width="22" height="8" rx="3" fill="#ffb452" />
						<path d="M52 58h34m-34 7h20" stroke="#91beec" stroke-width="3" />
					</g>
					<g class="piece origin-bottom rotate-12 pose:translate-x-1 pose:-translate-y-1 pose:rotate-[20deg]">
						<rect x="80" y="34" width="60" height="62" rx="6" fill="#f3fffb" stroke="#a9d8e6" />
						<path d="M86 46h47m-47 8h47m-47 8h47" stroke="#43c9ab" stroke-width="4" />
					</g>
					<g class="detail piece pose:-translate-y-[10px] pose:delay-[40ms]">
						<path d="M54 86V22q0-7 7-7h50l15 15v56Z" fill="white" stroke="#97c9e6" stroke-width="1.5" />
						<path d="M111 15v10q0 5 5 5h10Z" fill="#bbddf9" />
						<!-- Outlined lettering keeps the PDF label legible in a 64px tile. -->
						<rect x="59" y="28" width="62" height="28" rx="5" fill="#e33e4b" />
						<path d="M67 49V35h6a4 4 0 0 1 0 8h-6m17 6V35h4a7 7 0 0 1 0 14Zm18 0V35h11m-11 7h8" stroke="white" stroke-width="3.8" />
						<path d="M65 64h49m-49 7h32" stroke="#bbd4e9" stroke-width="3" />
					</g>
					<g class="piece origin-bottom pose:scale-y-90">
						<path d="M26 70q-1-9 9-9h110q10 0 9 9l-5 38q-1 11-12 11H43q-11 0-12-11Z" :fill="`url(#${id}-front)`" stroke="#2d79dc" stroke-width="1.6" />
						<path d="M29 70q0-6 7-6h108q6 0 7 6" stroke="#cdedff" stroke-width="3" />
						<rect x="73" y="76" width="34" height="9" rx="4.5" fill="#397fda" />
						<path d="M79 79h22" stroke="white" stroke-width="4" />
					</g>
				</g>
				<g class="piece origin-center pose:scale-125">
					<path d="M148 13q1 10 10 11-9 1-10 11-1-10-10-11 9-1 10-11" fill="#1ba6bf" />
					<path d="M160 30q0 4 4 4-4 0-4 4 0-4-4-4 4 0 4-4" fill="#3683e2" />
				</g>
			</g>

			<!-- The pins slide under the socket. The leads run out of the picture at top and bottom. -->
			<g v-else-if="kind === 'connectors'" transform="rotate(-13 90 64)">
				<defs>
					<linearGradient :id="id" x2="0" y2="1">
						<stop stop-color="#87e7cb" />
						<stop offset=".48" stop-color="#48c5a4" />
						<stop offset="1" stop-color="#16a17e" />
					</linearGradient>
				</defs>
				<g class="piece pose:translate-x-4">
					<path d="M5 171C5 101 4 64 41 64" stroke="#288d78" stroke-width="12" />
					<path d="M5 171C5 101 4 63 41 63" stroke="#5dccae" stroke-width="8" />
					<path d="M6 171C6 99 6 61 41 61" stroke="#a0f4dc" stroke-width="2" />
					<path d="M70 55h18m-18 18h18" stroke="#b37c34" stroke-width="7" />
					<path d="M70 54h18m-18 18h18" stroke="#ffcd65" stroke-width="4" />
					<rect x="34" y="53" width="17" height="22" rx="5" fill="#26aa88" stroke="#208a72" />
					<path d="M39 57v14m4-14v14" stroke="#127d68" stroke-width="2" />
					<path d="M45 59q0-16 17-16h12v42H62q-17 0-17-16Z" :fill="`url(#${id})`" stroke="#198d73" />
					<path d="M51 53q3-6 13-6" stroke="#baf6df" stroke-width="3" />
					<rect x="68" y="41" width="7" height="46" rx="3" :fill="`url(#${id})`" stroke="#128466" />
				</g>
				<g class="piece pose:-translate-x-[14px]">
					<path d="M175-46C175 26 176 64 141 64" stroke="#799099" stroke-width="12" />
					<path d="M175-46C175 26 176 63 141 63" stroke="#c3d3da" stroke-width="9" />
					<path d="M173-46C173 26 174 61 141 61" stroke="#fff" stroke-width="3" />
					<rect x="130" y="53" width="17" height="22" rx="5" fill="#b9c9d0" stroke="#879ca5" />
					<path d="M138 57v14m4-14v14" stroke="#8ba1ab" stroke-width="2" />
					<path d="M136 59q0-16-17-16h-11v42h11q17 0 17-16Z" fill="#dbe5e8" stroke="#879ca5" />
					<path d="M108 44h11q16 0 16 15v4q0 11-16 11h-11Z" fill="#fff" />
					<rect x="105" y="41" width="7" height="46" rx="3" fill="#edf3f7" stroke="#90a5af" />
					<circle cx="123" cy="63" r="4" fill="#a5b8c2" />
					<circle class="piece opacity-0 pose:opacity-100 pose:delay-[120ms]" cx="123" cy="63" r="4" fill="#1abe85" />
				</g>
				<path
					class="detail piece origin-center scale-75 pose:scale-110 pose:delay-[80ms]"
					d="M84 35l-4-7m12 6 1-10m6 13 6-7M84 94l-5 6m13-5v10m7-12 5 6"
					stroke="#f8ac26"
					stroke-width="3.5"
				/>
			</g>

			<!-- Three portraits, with their own cut-paper rims. -->
			<g v-else-if="kind === 'people'" class="paper" fill="#302b40">
				<g class="piece origin-center -translate-x-[9px] -rotate-[7deg] pose:-translate-x-[15px] pose:-translate-y-1 pose:-rotate-[15deg]">
					<circle cx="48" cy="66" r="30" fill="#ffd37e" stroke="white" stroke-width="4" />
					<path d="M25 67q0-27 21-27t22 32l4 9q-21 26-47 1Z" />
					<path d="M30 88q16-20 36 0-17 13-36 0" fill="#f37161" />
					<rect x="43" y="71" width="10" height="13" rx="5" fill="#e69a72" />
					<path d="M32 63q12-2 17-12 4 9 15 11v4a16 14 0 0 1-32 0Z" fill="#ffbc91" />
					<path d="M42 64v2m13-2v2m-10 5q3 3 6 0" stroke="#392c40" stroke-width="2.4" />
					<path d="M31 55l5-5" stroke="#ff8872" stroke-width="3" />
				</g>
				<g class="piece origin-center translate-x-[9px] rotate-[7deg] pose:translate-x-[15px] pose:-translate-y-1 pose:rotate-[15deg]">
					<circle cx="132" cy="66" r="30" fill="#a5e5da" stroke="white" stroke-width="4" />
					<path d="M113 87q19-22 38 0-18 15-38 0" fill="#3c70cf" />
					<rect x="127" y="70" width="10" height="14" rx="5" fill="#b26a4c" />
					<rect x="116" y="47" width="32" height="33" rx="15" fill="#cd8460" />
					<path d="M115 65c-7-5-5-13 0-14q-1-8 8-8 7-8 14-1 9-2 11 6 9 4 2 15l-4 3-3-10q-8 3-11-2-7 6-13 2l-2 10Z" />
					<path d="M125 64v2m13-2v2m-10 5q3 3 6 0" stroke="#302b40" stroke-width="2.4" />
				</g>
				<g class="piece origin-bottom pose:-translate-y-2 pose:scale-105 pose:delay-[40ms]">
					<circle cx="90" cy="65" r="35" fill="#bfb3ff" stroke="white" stroke-width="4.5" />
					<path d="M65 89q24-26 50 0-24 22-50 0" fill="#6354c4" />
					<rect x="84" y="71" width="12" height="16" rx="6" fill="#ea9b79" />
					<rect x="71" y="41" width="38" height="40" rx="18" fill="#ffd1a8" />
					<path d="M71 66Q62 49 75 43q3-9 17-7 14 1 17 10 5 9 0 19l-4-10q-9-1-15-8-4 8-14 9Z" />
					<path d="M82 63v2m16-2v2m-12 7q4 4 8 0" stroke="#302b40" stroke-width="2.6" />
					<g stroke="#302b40" stroke-width="2" fill="none">
						<circle cx="81" cy="64" r="6.5" />
						<circle cx="99" cy="64" r="6.5" />
						<path d="M88 63q2-2 4 0M74 63l-4-1m36 1 4-1" />
					</g>
				</g>
				<g class="detail piece origin-center translate-x-[9px] pose:translate-x-[15px] pose:-translate-y-2 pose:rotate-12 pose:delay-[80ms]">
					<circle cx="147" cy="88" r="13" fill="#5085ef" stroke="white" stroke-width="3" />
					<path d="M142 88h10m-5-5v10" stroke="white" stroke-width="3" />
				</g>
			</g>

			<!-- Sorbet: the two areas rise in sequence and the chat bubble lifts. -->
			<g v-else transform="translate(0 -5)">
				<defs>
					<linearGradient :id="`${id}-light`" x2=".5" y2="1">
						<stop stop-color="#fffefa" />
						<stop offset="1" stop-color="#fff4e8" />
					</linearGradient>
					<linearGradient :id="`${id}-peach`" x2=".2" y2="1">
						<stop stop-color="#ffb745" />
						<stop offset="1" stop-color="#ffdf91" />
					</linearGradient>
					<linearGradient :id="`${id}-berry`" x2=".3" y2="1">
						<stop stop-color="#fc736d" />
						<stop offset="1" stop-color="#e84c69" />
					</linearGradient>
					<linearGradient :id="`${id}-wine`" x2=".8" y2="1">
						<stop stop-color="#a14078" />
						<stop offset="1" stop-color="#632551" />
					</linearGradient>
				</defs>
				<g class="paper piece origin-center pose:-translate-y-[3px] pose:rotate-[3deg]">
					<g transform="rotate(5 90 70)">
						<rect x="29" y="25" width="124" height="88" rx="13" fill="#e1a58d" />
						<rect x="29" y="21" width="124" height="88" rx="13" :fill="`url(#${id}-light)`" stroke="#f4c3a9" stroke-width="1.5" />
						<rect x="41" y="32" width="32" height="5" rx="2.5" fill="#813459" />
						<rect x="76" y="32" width="13" height="5" rx="2.5" fill="#f3cdbf" />
						<circle cx="131" cy="35" r="3" fill="#ffb44d" />
						<circle cx="141" cy="35" r="3" fill="#f77073" />
						<path d="M40 49H142M40 66H142M40 83H142" stroke="#f4dccc" stroke-width="1.5" stroke-dasharray="3 4" />
						<g class="swell piece origin-bottom pose:scale-y-110"><path d="M40 82Q57 55 70 60C90 68 88 43 103 45S120 72 142 47V97H40Z" :fill="`url(#${id}-peach)`" /></g>
						<g class="swell piece origin-bottom pose:scale-y-[1.18] pose:delay-[50ms]">
							<path d="M40 86C55 85 60 70 73 70S85 87 103 73 126 78 142 55V97H40Z" :fill="`url(#${id}-berry)`" />
							<path d="M40 86C55 85 60 70 73 70S85 87 103 73 126 78 142 55" stroke="#fffbf1" stroke-width="3" stroke-linecap="round" />
							<circle cx="141" cy="55" r="4.8" fill="#ca3f64" stroke="#fff9ee" stroke-width="2.3" />
						</g>
					</g>
					<g class="detail piece origin-bottom pose:-translate-y-2 pose:-rotate-[8deg] pose:delay-[100ms]">
						<g transform="rotate(-9 47 102)">
							<path
								d="M32 84h27a12 12 0 0 1 12 12v9a12 12 0 0 1-12 12H46l-12 9v-9h-2a12 12 0 0 1-12-12v-9a12 12 0 0 1 12-12Z"
								:fill="`url(#${id}-wine)`"
								stroke="white"
								stroke-width="3"
								stroke-linejoin="round"
							/>
							<g fill="#fff3cd">
								<circle cx="35" cy="101" r="3" />
								<circle cx="45" cy="101" r="3" />
								<circle cx="55" cy="101" r="3" />
							</g>
						</g>
					</g>
				</g>
				<path class="piece origin-center pose:scale-125" d="M20 31l-6-4m11-3-3-7M17 39H9" stroke="#ff8852" stroke-width="3.8" stroke-linecap="round" />
			</g>
		</svg>
	</div>
</template>

<style scoped>
.instructions {
	--tint: #8560e0;
	--sky: #e2d5ff;
	--base: #e9eaff;
}
.documents {
	--tint: #398af1;
	--sky: #b8f3fa;
	--base: #e2edff;
}
.connectors {
	--tint: #37c6a3;
}
.people {
	--tint: #ff9279;
}

.scene {
	background: color-mix(in srgb, var(--tint) 12%, var(--surface-base));
}

.dashboards {
	--tint: #cc5d4f;
	--sky: #ffe1ab;
	--base: #ffe1e3;
}

.instructions,
.documents,
.dashboards {
	background: radial-gradient(ellipse at 68% 15%, var(--sky), transparent 82%), var(--base);
}

[data-theme="dark"] .instructions {
	--tint: #bb9df6;
	--sky: #44317a;
	--base: #282546;
}

[data-theme="dark"] .documents {
	--tint: #69c5ff;
	--sky: #183956;
	--base: #16253e;
}

[data-theme="dark"] .dashboards {
	--tint: #ffb987;
	--sky: #754127;
	--base: #41252c;
}

[data-theme="dark"] .paper {
	opacity: 0.9;
}

.scene::before {
	content: "";
	position: absolute;
	inset: 0;
	background: radial-gradient(circle, color-mix(in srgb, var(--tint) 35%, transparent) 0.8px, transparent 1px) center / 12px 12px;
	mask-image: radial-gradient(ellipse, black, transparent 85%);
}

.paper {
	filter: drop-shadow(0 2px 2px #1e20441a) drop-shadow(0 6px 6px #1e204414);
}

.piece {
	transform-box: fill-box;
	transition-property: transform, opacity;
	transition-duration: 260ms, 150ms;
	transition-timing-function: var(--ease-out-strong), ease;
}

/* Let one detail follow its card on the first greeting, including on touch screens.
   Individual translate keeps the hover/focus transform free during the entrance. */
@media (prefers-reduced-motion: no-preference) {
	[data-greet] .swell {
		animation: rise 270ms var(--ease-out-strong) var(--greet-delay, 0ms) backwards;
	}
	[data-greet] .swell + .swell {
		animation-delay: calc(var(--greet-delay, 0ms) + 75ms);
	}
	[data-greet] .detail {
		animation: arrive 260ms var(--ease-out-strong) calc(var(--greet-delay, 0ms) + 80ms) backwards;
	}
}

@keyframes rise {
	from {
		scale: 1 0.28;
	}
}

@keyframes arrive {
	from {
		opacity: 0;
		translate: 0 9px;
	}
}

@media (prefers-reduced-motion: reduce) {
	.piece {
		transition: none;
	}
}
</style>
