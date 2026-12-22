import { ref } from "vue";

/**
 * Whether the screen is phone-sized (narrower than Tailwind's `sm`, 640px), for the few choices
 * CSS cannot make on its own, such as how many rows a preview shows or a button's label. Layout
 * stays in `max-sm:` and `sm:` classes. One query for the whole app, kept up to date as the
 * window resizes or the phone turns.
 */
const query = typeof matchMedia === "function" ? matchMedia("(max-width: 639.98px)") : undefined;
export const phone = ref(Boolean(query?.matches));
query?.addEventListener?.("change", (event) => (phone.value = event.matches));
