import type * as PgClient from "@effect/sql-pg/PgClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { decodeRows } from "../runtime/Database.ts";

/** Each area is independent. A person can become an admin long after joining. */
export const areas = ["chat", "team", "org"] as const;
export type Area = (typeof areas)[number];
const Seen = Schema.Struct({ area: Schema.Literals(areas) });

/** After users and teams. Only the initial migration marks existing people and their current roles as returning. */
export const migrateOnboarding = (sql: PgClient.PgClient) =>
	sql.withTransaction(
		Effect.gen(function* () {
			yield* sql`select pg_advisory_xact_lock(hashtext('user_onboarding'))`;
			yield* sql`
			do $$ begin
				if to_regclass(format('%I.user_onboarding', current_schema())) is null then
					create table user_onboarding (
						user_id text not null references users (id) on delete cascade,
						area text not null check (area in ('chat', 'team', 'org')),
						primary key (user_id, area)
					);
					insert into user_onboarding (user_id, area)
						select id, 'chat' from users
						union all select id, 'org' from users where exists (select 1 from unnest(string_to_array(coalesce(role, ''), ',')) as r where btrim(r, chr(32) || chr(9) || chr(10) || chr(13) || chr(12) || chr(11)) = 'admin')
						union all select distinct m.user_id, 'team' from team_members m join teams t on t.id = m.team_id
							where m.role = 'admin' and t.archived_at is null;
				end if;
			end $$`;
		}),
	);

export function onboarding(sql: PgClient.PgClient) {
	return {
		seen: (userId: string) =>
			sql`select area from user_onboarding where user_id = ${userId}`.pipe(
				decodeRows(Seen),
				Effect.map((rows) => rows.map((row) => row.area)),
			),
		dismiss: (userId: string, area: Area) => sql`insert into user_onboarding (user_id, area) values (${userId}, ${area}) on conflict do nothing`.pipe(Effect.asVoid),
	};
}
