<script setup lang="ts">
defineProps<{ scene: "peak" | "plane" | "flight" | "observatory" | "balloon" }>();
</script>

<template>
	<svg class="block w-full" viewBox="0 0 480 178" aria-hidden="true" preserveAspectRatio="xMidYMid slice">
		<defs>
			<linearGradient id="welcome-sky" x2="0" y2="1">
				<stop stop-color="#98c5f6" />
				<stop offset=".74" stop-color="#e6f4ff" />
				<stop offset="1" stop-color="#fff" />
			</linearGradient>
			<linearGradient id="welcome-snow" x2="0.24" y2="1">
				<stop stop-color="#fff" />
				<stop offset="1" stop-color="#acd0f7" />
			</linearGradient>
			<linearGradient id="welcome-wing" x2=".95" y2=".3">
				<stop stop-color="#fff" />
				<stop offset="1" stop-color="#edf6ff" />
			</linearGradient>
			<linearGradient id="welcome-fold" x2="1" y2=".25">
				<stop stop-color="#5085cf" />
				<stop offset="1" stop-color="#b6d6f5" />
			</linearGradient>
			<filter id="welcome-grain">
				<feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="3" stitchTiles="stitch" />
			</filter>
			<path id="welcome-glint" d="M0 -7 Q.6 -.6 5 0 Q.6 .6 0 7 Q-.6 .6 -5 0 Q-.6 -.6 0 -7" />
		</defs>
		<path fill="url(#welcome-sky)" d="M0 0H480V178H0Z" />
		<circle :cx="scene === 'peak' ? 170 : 354" cy="68" r="26" fill="#ffda86" />
		<path fill="#fff" opacity=".54" d="M-5 72 Q17 45 39 61 Q70 17 106 64 Q120 60 136 77 Q97 73 -5 84ZM307 87 Q324 71 343 78 Q356 53 386 66 Q405 33 432 62 Q463 40 488 63V86Z" />
		<path fill="url(#welcome-snow)" d="M-4 114 Q17 84 54 93 Q87 56 119 95 Q137 86 165 114 L298 134 Q325 101 356 103 Q382 77 408 92 Q442 54 488 84 V180H-4Z" />
		<path fill="#a2c3e9" d="M0 123 L63 98 99 110 112 106 180 135 296 133 382 98 402 105 455 85 480 90V178H0Z" />
		<g v-if="scene === 'peak'">
			<path d="M246 61V21" stroke="#1b4572" stroke-width="2.5" />
			<path d="M247 22C259 14 271 32 289 21L283 33L288 44C272 54 260 35 247 43Z" fill="#f97346" />
			<path fill="#4477b5" d="M65 177L153 123 171 116 195 92 206 90 245 54 298 104 312 103 422 178Z" />
			<path fill="#78a8df" d="M245 54L233 94 259 123 246 178H82Z" />
			<path fill="#fff" d="M133 143L172 114 194 90 205 88 245 54 223 97 202 108 202 101 174 124 174 118Z" />
			<path fill="#dbeeff" d="M245 54L299 105 280 96 272 98 253 80 255 92 236 77Z" />
		</g>
		<g v-else-if="scene === 'balloon'">
			<g transform="translate(134 73) scale(.34)" opacity=".76">
				<path d="M-39 0a39 39 0 0 1 78 0Q39 22 9 54H-9Q-39 22-39 0" fill="#507eca" />
				<path d="M0-39Q-31-26-6 54H6Q31-26 0-39" fill="white" />
				<path d="M-9 60h18v13H-9z" fill="#28477e" />
			</g>
			<g>
				<path d="M228 96L234 114H246L252 96" stroke="#365d87" fill="none" stroke-width="1.5" />
				<path d="M232 111H248L246 122H234Z" fill="#845838" />
				<path d="M232 112H248" stroke="#d89545" stroke-width="3" stroke-linecap="round" />
				<path d="M197 56C197 1 283 1 283 56C283 76 264 86 252 103H228C216 86 197 76 197 56Z" fill="#ed7547" />
				<path d="M240 15C196 19 207 72 231 103H249C273 72 284 19 240 15" fill="#fff9ee" />
				<path d="M240 15C220 19 225 72 235 103H245C255 72 260 19 240 15" fill="#f5884a" />
				<path d="M197 56C197 76 216 86 228 103H252C264 86 283 76 283 56Q245 82 197 56" fill="#aa4a36" opacity=".14" />
				<path d="M228 102H252" stroke="#dc6236" stroke-width="4" stroke-linecap="round" />
			</g>
		</g>
		<g v-else-if="scene === 'observatory'">
			<path fill="#688fbe" d="M88 172L168 119L229 101L288 108L378 168Z" />
			<path fill="#fbfcff" d="M179 128V80H285V131Z" />
			<path fill="#bfd6ee" d="M234 80H285V130H234Z" />
			<path fill="#355b8a" d="M181 80a51 51 0 0 1 102 0Z" />
			<path fill="url(#welcome-snow)" d="M181 80A51 51 0 0 1 232 29Q208 43 210 80Z" />
			<path fill="#8bb7e3" d="M210 80Q208 43 232 29Q258 42 254 80Z" />
			<path fill="#6496ca" d="M255 35Q285 50 283 80H272Q271 48 255 35" />
			<g transform="translate(243 63) rotate(-32)">
				<rect x="0" y="-7" width="56" height="14" rx="3" fill="#34517b" />
				<rect x="12" y="-10" width="47" height="20" rx="2" fill="#fff" />
				<rect x="52" y="-12" width="9" height="24" rx="2" fill="#f1874f" />
			</g>
			<path d="M177 81H287" stroke="#385e8a" stroke-width="6" stroke-linecap="round" />
			<path fill="#4776ac" d="M193 93h10v15h-10zm20 0h10v15h-10zm41-1h14v32h-14z" />
			<path fill="#527eae" d="M92 159L166 124Q201 118 226 123T284 122L336 152L234 169Z" />
		</g>
		<g v-else>
			<g v-if="scene === 'flight'" transform="translate(21 43) scale(.44)">
				<path fill="#fff" d="M174 55L303 31 228 81Z" />
				<path fill="#558ac9" d="M217 76L303 31 228 108Z" />
				<path fill="#fff" d="M231 82L303 31 268 109Z" />
			</g>
			<path
				d="M38 141 C71 101 133 150 151 111 C165 78 120 86 138 110 Q158 134 222 95"
				stroke="#356ca8"
				stroke-dasharray="4 5"
				stroke-linecap="round"
				stroke-width="1.6"
				fill="none"
			/>
			<g>
				<path fill="url(#welcome-wing)" d="M174 55L303 31 228 81Z" />
				<path fill="url(#welcome-fold)" d="M217 76L303 31 228 108Z" />
				<path fill="#315386" d="M228 108L231 82 303 31Z" />
				<path fill="url(#welcome-wing)" d="M231 82L303 31 268 109Z" />
				<path d="M174 55L303 31 268 109" stroke="white" fill="none" stroke-width="1.5" />
			</g>
		</g>
		<path fill="#6897cf" d="M0 98L62 116 83 126 116 123 185 157 281 150 358 114 395 119 451 91 480 88V178H0Z" />
		<path fill="#416ba4" d="M0 122L57 135 117 153 319 159 406 123 447 124 480 110V178H0Z" />
		<path
			fill="url(#welcome-snow)"
			d="M-3 116Q22 103 43 134Q62 121 94 146Q122 138 141 156 Q184 127 217 151 Q252 119 286 146Q325 119 356 140 Q380 119 408 136Q434 100 486 126V182H-3Z"
		/>
		<g fill="white">
			<use href="#welcome-glint" x="146" y="40" />
			<use href="#welcome-glint" x="326" y="102" />
			<use href="#welcome-glint" x="83" y="85" />
			<circle cx="158" cy="28" r="1.6" />
			<circle cx="316" cy="113" r="1.5" />
			<circle cx="405" cy="34" r="2" />
		</g>
		<rect width="480" height="178" filter="url(#welcome-grain)" opacity=".23" style="mix-blend-mode: multiply" />
		<path
			fill="var(--surface-elevation-1)"
			d="M-1 135Q33 129 59 159Q89 146 117 161Q145 154 173 166 Q203 149 231 167 Q264 146 292 160 Q323 146 357 162Q390 142 424 156Q451 129 481 136V179H-1Z"
		/>
	</svg>
</template>
