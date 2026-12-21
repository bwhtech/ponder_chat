import assert from "node:assert/strict";
import { describe, test } from "vitest";
import type { SkillInfo } from "./ConnectorStore.ts";
import { assignSkillIds, formatSkillContent, skillRelativeFiles, toSkillInfo } from "./skills.ts";

const makeSkill = (uri: string, name: string, description: string, files: string[] = []): SkillInfo => ({
	uri,
	frontmatter: { name, description },
	resources: [
		{ uri, digest: `sha256:${"a".repeat(64)}`, size: 10 },
		...files.map((path) => ({
			uri: `${uri.slice(0, -"SKILL.md".length)}${path}`,
			digest: `sha256:${"b".repeat(64)}`,
			size: 20,
		})),
	],
});

describe("MCP skills helpers", () => {
	test("toSkillInfo keeps exact frontmatter and resources", () => {
		const raw = {
			uri: "skill://design/SKILL.md",
			frontmatter: { name: "design", description: "UI rules", license: "MIT" },
			resources: [{ uri: "skill://design/SKILL.md", digest: `sha256:${"1".repeat(64)}`, size: 42 }],
		};
		assert.deepEqual(toSkillInfo(raw), raw);
		assert.equal(toSkillInfo({ ...raw, resources: "dynamic" }).resources, "dynamic");
	});

	test("skillRelativeFiles lists sorted supporting files excluding SKILL.md", () => {
		const skill = makeSkill("skill://design/SKILL.md", "design", "Design rules", ["references/tokens.md", "references/app-shell.md"]);
		assert.deepEqual(skillRelativeFiles(skill), ["references/app-shell.md", "references/tokens.md"]);
		assert.deepEqual(skillRelativeFiles({ uri: "skill://dyn/SKILL.md", resources: "dynamic" }), []);
	});

	test("assignSkillIds namespaces by slug and disambiguates intra-server collisions", () => {
		const unique = [makeSkill("skill://brief/SKILL.md", "brief", "Brief"), makeSkill("skill://design/SKILL.md", "design", "Design")];
		assert.deepEqual(
			assignSkillIds("sketch", unique).map((each) => each.id),
			["sketch/brief", "sketch/design"],
		);

		const colliding = [
			makeSkill("skill://acme/billing/refunds/SKILL.md", "refunds", "Billing refunds"),
			makeSkill("skill://acme/support/refunds/SKILL.md", "refunds", "Support refunds"),
			makeSkill("skill://acme/other/SKILL.md", "other", "Other"),
		];
		assert.deepEqual(
			assignSkillIds("erp", colliding).map((each) => each.id),
			["erp/acme/billing/refunds", "erp/acme/support/refunds", "erp/other"],
		);
	});

	test("formatSkillContent tags provenance, lists supporting files, and handles binary files", () => {
		const skill = makeSkill("skill://design/SKILL.md", "design", "Design rules", ["references/lists.md"]);
		const main = formatSkillContent({
			connectorSlug: "sketch",
			connectorName: "Sketch",
			skillId: "sketch/design",
			skill,
			loaded: { uri: skill.uri, bytes: new Uint8Array(), text: "---\nname: design\n---\n# Design", verified: true, body: "# Design" },
		});
		assert.match(main, /^<connector-skill connector="sketch" skill="sketch\/design">/);
		assert.match(main, /# Design/);
		assert.match(main, /references\/lists\.md/);
		assert.match(main, /<\/connector-skill>$/);

		const ref = formatSkillContent({
			connectorSlug: "sketch",
			connectorName: "Sketch",
			skillId: "sketch/design",
			skill,
			file: "references/lists.md",
			loaded: { uri: "skill://design/references/lists.md", bytes: new Uint8Array(), text: "# Lists", verified: true },
		});
		assert.match(ref, /^<connector-skill-file connector="sketch" skill="sketch\/design" file="references\/lists\.md">/);
		assert.match(ref, /# Lists/);

		const binary = formatSkillContent({
			connectorSlug: "sketch",
			connectorName: "Sketch",
			skillId: "sketch/design",
			skill,
			file: "assets/logo.png",
			loaded: { uri: "skill://design/assets/logo.png", mimeType: "image/png", bytes: new Uint8Array([1, 2, 3]), verified: true },
		});
		assert.match(binary, /Binary file \(image\/png, 3 bytes\)/);
	});
});
