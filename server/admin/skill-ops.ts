import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Skills from "../skills.ts";
import type { Actor } from "./AdminActions.ts";
import type * as AdminEvents from "./AdminEvents.ts";

/**
 * Internal implementation of audited Platform Skill mutations (create, locked update,
 * toggle enabled, delete) behind the `AdminActions` seam, shared by `/api/admin/skills`
 * and `/mcp` so both surfaces keep identical row-locking and audit records.
 */

type SkillOpsDeps = {
	readonly skills: Skills.Skills["Service"];
	readonly events: AdminEvents.AdminEvents["Service"];
};

/** A Platform Skill in the activity log: settings and whether instructions changed, never the instructions body. */
function skillFields(skill: Skills.SkillDetail, before?: Skills.SkillDetail) {
	const { id, name, description, automatic, enabled } = skill;
	return { id, name, description, automatic, enabled, ...(before !== undefined && { instructionsChanged: before.body !== skill.body }) };
}

export function makeSkillOps({ skills, events }: SkillOpsDeps) {
	const record = (actor: Actor, action: string, details: Pick<AdminEvents.AdminEvent, "before" | "after">) => events.record({ actor, action, ...details });

	const createSkill = Effect.fn("AdminActions.createSkill")(function* (actor: Actor, input: Omit<Skills.SkillInput, "id" | "expectedUpdatedAt">) {
		const result = yield* skills.save(input, actor.id);
		if (result.ok) yield* record(actor, "create-skill", { after: skillFields(result.skill) });
		return result;
	});

	const updateSkill = Effect.fn("AdminActions.updateSkill")(function* (actor: Actor, id: number, changes: Skills.PatchSkillInput) {
		const result = yield* skills.patch(id, changes, actor.id);
		if (result.ok) {
			yield* record(actor, "update-skill", {
				before: skillFields(result.before),
				after: skillFields(result.skill, result.before),
			});
			return { ok: true as const, skill: result.skill };
		}
		return result;
	});

	const setSkillEnabled = Effect.fn("AdminActions.setSkillEnabled")(function* (actor: Actor, id: number, enabled: boolean) {
		const skill = Option.getOrUndefined(yield* skills.get(id));
		const outcome = yield* skills.setEnabled(id, enabled, actor.id);
		if (outcome === "empty") return "empty" as const;
		if (outcome !== "ok" || skill === undefined) return "missing" as const;
		yield* record(actor, enabled ? "enable-skill" : "disable-skill", { after: { id: skill.id, name: skill.name, enabled } });
		return "ok" as const;
	});

	const deleteSkill = Effect.fn("AdminActions.deleteSkill")(function* (actor: Actor, id: number) {
		const skill = Option.getOrUndefined(yield* skills.get(id));
		if (skill === undefined) return false;
		const removed = yield* skills.remove(id, actor.id);
		if (!removed) return false;
		yield* record(actor, "delete-skill", { before: skillFields(skill) });
		return true;
	});

	return { createSkill, updateSkill, setSkillEnabled, deleteSkill };
}
