import { VueQueryPlugin } from "@tanstack/vue-query";
import { createApp } from "vue";
import { RouterLink } from "vue-router";
import App from "./App.vue";
import { loadLogos } from "./brand";
import "./last-input";
import "./option-highlight";
import { queryClient } from "./query-client";
import "./style.css";

// The width of a thin scrollbar, which the transcript reserves on both sides (style.css, .scroll-gutter-match).
const probe = Object.assign(document.createElement("div"), { className: "scrollbar-thin" });
// Measured as a reserved gutter, the way the transcript reserves it: Chrome reports 0 for a plain overflow: scroll box.
probe.style.cssText = "position:absolute;visibility:hidden;overflow:auto;scrollbar-gutter:stable;width:100px;height:100px";
document.body.append(probe);
document.documentElement.style.setProperty("--scroll-gutter", `${probe.offsetWidth - probe.clientWidth}px`);
probe.remove();

// From the boot data when the server sent it, so the first screen has the right logo.
void loadLogos();

// The open thread lives in the URL (?t=<id>); App loads it.
// Admin panels embedded in SettingsDialog use <RouterLink> without importing it.
createApp(App).use(VueQueryPlugin, { queryClient }).component("RouterLink", RouterLink).mount("#app");
