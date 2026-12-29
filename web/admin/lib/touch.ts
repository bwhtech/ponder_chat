/**
 * A 44px area on touch for a Switch, on the control itself. The `touch-target` class would
 * land on frappe-ui's wrapper, whose area then covers the control and takes its taps.
 */
export const SWITCH_TOUCH =
	"[&_[data-slot=control]]:relative [@media(pointer:coarse)]:[&_[data-slot=control]]:after:absolute [@media(pointer:coarse)]:[&_[data-slot=control]]:after:left-1/2 [@media(pointer:coarse)]:[&_[data-slot=control]]:after:top-1/2 [@media(pointer:coarse)]:[&_[data-slot=control]]:after:size-11 [@media(pointer:coarse)]:[&_[data-slot=control]]:after:-translate-x-1/2 [@media(pointer:coarse)]:[&_[data-slot=control]]:after:-translate-y-1/2 [@media(pointer:coarse)]:[&_[data-slot=control]]:after:content-['']";
