/**
 * A menu that closes puts focus back on its button from code, and the browser then shows the
 * keyboard's focus ring there, after a click too. This marks the page while the last input was a
 * pointer, so a button can keep the ring for the keyboard (`keyboard-focus:`, tailwind.config.js).
 */
const page = document.documentElement;
document.addEventListener("pointerdown", () => (page.dataset.lastInput = "pointer"), true);
document.addEventListener("keydown", () => delete page.dataset.lastInput, true);
