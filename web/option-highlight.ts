/**
 * frappe-ui's Combobox draws its list outside reka's root, so reka never hears the pointer leave
 * and the last hovered option stays highlighted. Put the highlight back where the list opened:
 * on the picked option, or the first. Only when the option left still has it, so the arrow keys
 * keep theirs when the list scrolls under a resting pointer.
 */
document.addEventListener("pointerout", ({ target, relatedTarget, pointerType }) => {
	if (pointerType === "touch" || !(target instanceof Element)) return;
	const left = target.closest("[data-selection] [role=option][data-highlighted]");
	if (!left || (relatedTarget instanceof Element && relatedTarget.closest("[role=option]"))) return;
	const options = left.closest("[data-selection]")!;
	const resting = options.querySelector("[role=option][data-state=checked]") ?? options.querySelector("[role=option]:not([data-disabled])");
	// reka highlights the option a pointer moves over, without focusing it or scrolling to it.
	resting?.dispatchEvent(new PointerEvent("pointermove"));
});
