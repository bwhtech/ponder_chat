import * as PgClient from "@effect/sql-pg/PgClient";
import type { UIMessage } from "ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";
import { nameFromFirstMessage } from "../../shared/thread-name.ts";
import * as Tracing from "../tracing/Tracing.ts";

/**
 * The person's threads: their messages, title and owner, in the `threads` table. A thread
 * belongs to the person who started it, and every method that changes one takes the
 * owner, so it acts only on that person's thread.
 *
 * Failures are the database's own (SqlError): a caller that can't act on one lets it
 * reach its boundary (route, runStep), which answers or retries as before. A row that
 * does not decode is a bug, not a failure: a defect.
 */

/**
 * A thread in the person's list (GET /api/threads, the boot page). The web app reads this
 * type. `workspaceId` only for a chat in a workspace (workspaces/Workspaces.ts).
 */
export type ThreadSummary = {
	id: string;
	title: string;
	updatedAt: string;
	messages: number;
	workspaceId?: string;
	/** Only for a chat that a schedule's run opened (schedules/). */
	scheduleId?: string;
	/** Only when true: a schedule's chat that the person has not opened since its run. */
	unread?: true;
};

/** How long a chat stays in the trash before it is deleted for good (workflow/sweep.ts). */
export const TRASH_DAYS = 30;

/** A chat in the person's trash (Settings → Trash): when it went there, and when it is deleted for good. */
export type TrashedThread = { id: string; title: string; trashedAt: string; deletesAt: string };

/** A chat in the trash for TRASH_DAYS, for the sweep to delete for good. */
export type ExpiredThread = { id: string; owner: string };

/** A chat that a schedule's run opens: its title is set, and it stays unread until the person opens it. */
export type ScheduledThread = { id: string; owner: string; title: string; scheduleId: string; workspaceId: string | null; messages: UIMessage[] };

/** A saved thread's version, for the cache of GET /api/threads/:id: when it was saved, and its workspace. */
export type ThreadVersion = { updatedAt: Date; workspaceId: string | null };
/** A saved thread's owner, workspace and trash state, read in one query (workflow/replies.ts). */
export type ThreadMeta = { owner: string; workspaceId: string | null; deletedAt: Date | null };
/** A saved thread's metadata together with its messages, read in one query (workflow/replies.ts). */
export type LoadedThread = ThreadMeta & { messages: UIMessage[] };

/** The AI SDK's messages, as the app saved them. Only that each is an object is checked, as before: the AI SDK owns their shape. */
const Messages = Schema.mutable(Schema.Array(Schema.declare((value): value is UIMessage => Predicate.isObject(value))));

const MessagesRow = Schema.Struct({ messages: Messages });
const MetaRow = Schema.Struct({ owner: Schema.String, workspace_id: Schema.NullOr(Schema.String), deleted_at: Schema.NullOr(Schema.Date) });
const LoadedThreadRow = Schema.Struct({
	owner: Schema.String,
	workspace_id: Schema.NullOr(Schema.String),
	deleted_at: Schema.NullOr(Schema.Date),
	messages: Messages,
});
const VersionRow = Schema.Struct({ updated_at: Schema.Date, workspace_id: Schema.NullOr(Schema.String) });
const WorkspaceRow = Schema.Struct({ workspace_id: Schema.NullOr(Schema.String) });
const OwnerRow = Schema.Struct({ owner: Schema.String });
const SummaryRow = Schema.Struct({
	id: Schema.String,
	title: Schema.NullOr(Schema.String),
	updated_at: Schema.Date,
	messages: Schema.Number,
	first: Schema.NullOr(Schema.String),
	workspace_id: Schema.NullOr(Schema.String),
	schedule_id: Schema.NullOr(Schema.String),
	unread: Schema.Boolean,
});
const ScheduleRow = Schema.Struct({ schedule_id: Schema.NullOr(Schema.String) });
const ThreadOfOwner = Schema.Struct({ id: Schema.String, owner: Schema.String });
const TrashedRow = Schema.Struct({ id: Schema.String, title: Schema.NullOr(Schema.String), first: Schema.NullOr(Schema.String), deleted_at: Schema.Date });
const TrashRow = Schema.Struct({ deleted_at: Schema.NullOr(Schema.Date) });

export class Threads extends Context.Service<
	Threads,
	{
		/** Creates and updates the table, its search column and its indexes. Startup runs it first. */
		readonly migrate: Effect.Effect<void, SqlError>;
		/** The thread's messages, or none for a thread not saved yet. Any owner's: callers check the owner first. */
		readonly load: (id: string) => Effect.Effect<UIMessage[], SqlError>;
		/**
		 * The thread's messages as the JSON text Postgres holds, "[]" for a thread not saved yet.
		 * For GET /api/threads/:id (thread-cache.ts), which sends them as they are: a long thread
		 * is close to 1 MB, and parsing it only to write it out again costs the event loop.
		 */
		readonly loadJson: (id: string) => Effect.Effect<string, SqlError>;
		/** When the person's thread was last saved, and its workspace; none for one not saved yet (or not theirs). Its version for caching. */
		readonly version: (id: string, owner: string) => Effect.Effect<Option.Option<ThreadVersion>, SqlError>;
		/** Whose thread this is, in the trash too; none for a new one. */
		readonly owner: (id: string) => Effect.Effect<Option.Option<string>, SqlError>;
		/** The thread's owner, workspace and trash state in one query; none for a new one. */
		readonly meta?: (id: string) => Effect.Effect<Option.Option<ThreadMeta>, SqlError>;
		/** The thread's metadata and messages in one query; none for a new one. */
		readonly loadWithMeta?: (id: string) => Effect.Effect<Option.Option<LoadedThread>, SqlError>;
		/** The workspace the thread is in; none for a thread in no workspace, or not saved yet. */
		readonly workspaceOf: (id: string) => Effect.Effect<Option.Option<string>, SqlError>;
		/**
		 * Saves the person's thread. Someone else's thread with the same id is left alone. The
		 * workspace is set only when the thread is first saved, and never changes after.
		 */
		readonly save: (id: string, owner: string, messages: UIMessage[], workspaceId?: string) => Effect.Effect<void, SqlError>;
		/** Saves a reply into the person's thread. False, and nothing saved, when the thread was deleted. */
		readonly update: (id: string, owner: string, messages: UIMessage[]) => Effect.Effect<boolean, SqlError>;
		/**
		 * A person's threads, newest first, at most 200. Untitled threads are named by their first
		 * message. With a workspace, only the person's threads in it, chosen before the limit: a
		 * workspace's older chats are not crowded out by newer chats elsewhere.
		 */
		readonly list: (owner: string, workspaceId?: string) => Effect.Effect<ThreadSummary[], SqlError>;
		/**
		 * Saves a schedule's new chat, unread, unless a chat with its id is saved already (a run
		 * started again after a crash): then nothing changes. True when this saved it.
		 */
		readonly createScheduled: (thread: ScheduledThread) => Effect.Effect<boolean, SqlError>;
		/** The schedule whose run opened the thread; none for a chat the person started. */
		readonly scheduleOf: (id: string) => Effect.Effect<Option.Option<string>, SqlError>;
		/** Marks the person's thread read. False when it is not theirs. */
		readonly markRead: (id: string, owner: string) => Effect.Effect<boolean, SqlError>;
		/** Renames the person's thread; an empty title goes back to the first message. False when it is not theirs. */
		readonly rename: (id: string, owner: string, title: string) => Effect.Effect<boolean, SqlError>;
		/** Deletes the person's thread for good, in the trash or not. False when it is not theirs. */
		readonly remove: (id: string, owner: string) => Effect.Effect<boolean, SqlError>;
		/**
		 * Moves the person's thread to the trash: it leaves every list, search and GET as a
		 * deleted one does, and keeps its id. False when it is not theirs, or in the trash already.
		 */
		readonly trash: (id: string, owner: string) => Effect.Effect<boolean, SqlError>;
		/** Brings the person's thread back from the trash, where it was in their list. False when it is not in their trash. */
		readonly restore: (id: string, owner: string) => Effect.Effect<boolean, SqlError>;
		/** Whether the thread is in the trash. */
		readonly inTrash: (id: string) => Effect.Effect<boolean, SqlError>;
		/** The person's trash, the latest first, at most 200. */
		readonly trashed: (owner: string) => Effect.Effect<TrashedThread[], SqlError>;
		/** Threads in the trash for TRASH_DAYS or more, at most 100, the oldest first. */
		readonly expired: Effect.Effect<ReadonlyArray<ExpiredThread>, SqlError>;
	}
>()("ponder/threads/Threads") {}

const make = Effect.gen(function* () {
	const sql = yield* PgClient.PgClient;

	/**
	 * Words of each thread for search (thread-search.ts): its title, and the text the person
	 * and Ponder wrote, not tool output or files. The "simple" dictionary does not stem, so it
	 * works the same in every language. The text is the JSON of the parts, with its escapes
	 * blanked and cut to 500,000 characters, so a huge thread can't overflow a tsvector.
	 */
	const migrateSearch = Effect.gen(function* () {
		yield* sql.unsafe(`
			alter table threads add column if not exists search tsvector generated always as (
				setweight(to_tsvector('simple'::regconfig, coalesce(title, '')), 'A') ||
				setweight(to_tsvector('simple'::regconfig, left(regexp_replace(
					jsonb_path_query_array(messages, '$[*].parts[*] ? (@.type == "text").text')::text,
					'\\\\[nrtbf"\\\\/]|\\\\u[0-9a-fA-F]{4}', ' ', 'g'), 500000)), 'B')
			) stored`);
		yield* sql`create index if not exists threads_search on threads using gin (search)`;
	});

	const migrate = Effect.gen(function* () {
		yield* sql`
			create table if not exists threads (
				id text primary key,
				messages jsonb not null default '[]',
				updated_at timestamptz not null default now()
			)`;
		// Threads belong to the person who started them; a title replaces the first message as the name.
		yield* sql`alter table threads add column if not exists owner text not null default 'default'`;
		yield* sql`alter table threads add column if not exists title text`;
		yield* sql`create index if not exists threads_owner_updated on threads (owner, updated_at desc)`;
		// The chat's workspace, set by its first message. Its foreign key is Workspaces.migrate's, which runs after.
		yield* sql`alter table threads add column if not exists workspace_id text`;
		yield* sql`create index if not exists threads_workspace on threads (workspace_id) where workspace_id is not null`;
		// A chat that a schedule's run opened (schedules/): its schedule, kept after the schedule
		// is deleted, and unread until the person opens it.
		yield* sql`alter table threads add column if not exists schedule_id text`;
		yield* sql`alter table threads add column if not exists unread boolean not null default false`;
		yield* sql`create index if not exists idx_threads_schedule on threads (schedule_id) where schedule_id is not null`;
		// A chat in the trash: when it went there. TRASH_DAYS later the sweep deletes it for good.
		yield* sql`alter table threads add column if not exists deleted_at timestamptz`;
		yield* sql`create index if not exists threads_trash on threads (owner, deleted_at desc) where deleted_at is not null`;
		yield* sql`create index if not exists threads_owner_active_updated on threads (owner, updated_at desc) where deleted_at is null`;
		yield* sql`create index if not exists threads_owner_workspace_active_updated on threads (owner, workspace_id, updated_at desc) where deleted_at is null and workspace_id is not null`;
		yield* migrateSearch;
		yield* migrateSummaryColumns;
	});

	/**
	 * What the list shows of each thread, kept by Postgres when the thread is saved. Reading
	 * them from the messages on every list read the whole JSON of every thread in the list
	 * (a long one is close to 1 MB), so the list was bound by Postgres.
	 */
	const migrateSummaryColumns = Effect.gen(function* () {
		// One ALTER TABLE: each stored column added rewrites the table, and this rewrites it once.
		// first_text is the first line of the first message, trimmed and then cut: only it names
		// the thread (shared/thread-name.ts), and a pasted message can be huge.
		yield* sql.unsafe(`
			alter table threads
				add column if not exists message_count integer generated always as (jsonb_array_length(messages)) stored,
				add column if not exists first_text text generated always as (
					left(regexp_replace(split_part(
						jsonb_path_query_first(messages, '$[*] ? (@.role == "user").parts[*] ? (@.type == "text").text') #>> '{}',
						E'\\n', 1), '^\\s+|\\s+$', '', 'g'), 1000)
				) stored`);
	});

	const findMessagesJson = SqlSchema.findOneOption({
		Request: Schema.String,
		Result: Schema.Struct({ messages: Schema.String }),
		execute: (id) => sql`select messages::text as messages from threads where id = ${id}`,
	});
	const findMessages = SqlSchema.findOneOption({
		Request: Schema.String,
		Result: MessagesRow,
		execute: (id) => sql`select messages from threads where id = ${id}`,
	});
	const findVersion = SqlSchema.findOneOption({
		Request: ThreadOfOwner,
		Result: VersionRow,
		execute: ({ id, owner }) => sql`select updated_at, workspace_id from threads where id = ${id} and owner = ${owner} and deleted_at is null`,
	});
	const findWorkspace = SqlSchema.findOneOption({
		Request: Schema.String,
		Result: WorkspaceRow,
		execute: (id) => sql`select workspace_id from threads where id = ${id}`,
	});
	const findOwner = SqlSchema.findOneOption({
		Request: Schema.String,
		Result: OwnerRow,
		execute: (id) => sql`select owner from threads where id = ${id}`,
	});
	const findMeta = SqlSchema.findOneOption({
		Request: Schema.String,
		Result: MetaRow,
		execute: (id) => sql`select owner, workspace_id, deleted_at from threads where id = ${id}`,
	});
	const findWithMeta = SqlSchema.findOneOption({
		Request: Schema.String,
		Result: LoadedThreadRow,
		execute: (id) => sql`select owner, workspace_id, deleted_at, messages from threads where id = ${id}`,
	});
	const findSummaries = SqlSchema.findAll({
		Request: Schema.Struct({ owner: Schema.String, workspaceId: Schema.NullOr(Schema.String) }),
		Result: SummaryRow,
		execute: ({ owner, workspaceId }) => sql`
			select id, title, updated_at, message_count as messages, first_text as first, workspace_id, schedule_id, unread
			from threads where owner = ${owner} and deleted_at is null ${workspaceId === null ? sql`` : sql`and workspace_id = ${workspaceId}`}
			order by updated_at desc limit 200`,
	});

	// The span's name and attribute are the ones it had before Effect: tracing.spec.ts looks for them.
	const load = Effect.fn("thread.load")(function* (id: string) {
		const row = yield* findMessages(id).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		const messages = Option.match(row, { onNone: (): UIMessage[] => [], onSome: (found) => found.messages });
		yield* Tracing.annotate({ "ponder.messages": messages.length });
		return messages;
	});

	const loadJson = Effect.fn("thread.loadJson")(function* (id: string) {
		const row = yield* findMessagesJson(id).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return Option.match(row, { onNone: () => "[]", onSome: (found) => found.messages });
	});

	const version = Effect.fn("Threads.version")(function* (id: string, owner: string) {
		const row = yield* findVersion({ id, owner }).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return Option.map(row, (found): ThreadVersion => ({ updatedAt: found.updated_at, workspaceId: found.workspace_id }));
	});

	const owner = Effect.fn("Threads.owner")(function* (id: string) {
		const row = yield* findOwner(id).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return Option.map(row, (found) => found.owner);
	});

	const meta = Effect.fn("Threads.meta")(function* (id: string) {
		const row = yield* findMeta(id).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return Option.map(row, (found): ThreadMeta => ({ owner: found.owner, workspaceId: found.workspace_id, deletedAt: found.deleted_at }));
	});

	const loadWithMeta = Effect.fn("Threads.loadWithMeta")(function* (id: string) {
		const row = yield* findWithMeta(id).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return Option.map(row, (found): LoadedThread => ({ owner: found.owner, workspaceId: found.workspace_id, deletedAt: found.deleted_at, messages: found.messages }));
	});

	const workspaceOf = Effect.fn("Threads.workspaceOf")(function* (id: string) {
		const row = yield* findWorkspace(id).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return Option.flatMap(row, (found) => Option.fromNullishOr(found.workspace_id));
	});

	const save = Effect.fn("Threads.save")(function* (id: string, owner: string, messages: UIMessage[], workspaceId?: string) {
		// The update leaves workspace_id alone: a chat's workspace never changes.
		yield* sql`
			insert into threads (id, owner, messages, workspace_id) values (${id}, ${owner}, ${sql.json(messages)}, ${workspaceId ?? null})
			on conflict (id) do update set messages = excluded.messages, updated_at = now()
			where threads.owner = excluded.owner and threads.deleted_at is null`;
	});

	const update = Effect.fn("Threads.update")(function* (id: string, owner: string, messages: UIMessage[]) {
		const rows = yield* sql`update threads set messages = ${sql.json(messages)}, updated_at = now() where id = ${id} and owner = ${owner} and deleted_at is null returning id`;
		return rows.length > 0;
	});

	const list = Effect.fn("Threads.list")(function* (owner: string, workspaceId?: string) {
		const rows = yield* findSummaries({ owner, workspaceId: workspaceId ?? null }).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return rows.map((row): ThreadSummary => ({
			id: row.id,
			title: row.title || nameFromFirstMessage(row.first),
			updatedAt: row.updated_at.toISOString(),
			messages: row.messages,
			...(row.workspace_id && { workspaceId: row.workspace_id }),
			...(row.schedule_id && { scheduleId: row.schedule_id }),
			...(row.unread && { unread: true as const }),
		}));
	});

	const createScheduled = Effect.fn("Threads.createScheduled")(function* (thread: ScheduledThread) {
		const rows = yield* sql`
			insert into threads (id, owner, messages, workspace_id, title, schedule_id, unread)
			values (${thread.id}, ${thread.owner}, ${sql.json(thread.messages)}, ${thread.workspaceId}, ${thread.title}, ${thread.scheduleId}, true)
			on conflict (id) do nothing
			returning id`;
		return rows.length > 0;
	});

	const findSchedule = SqlSchema.findOneOption({
		Request: Schema.String,
		Result: ScheduleRow,
		execute: (id) => sql`select schedule_id from threads where id = ${id}`,
	});

	const scheduleOf = Effect.fn("Threads.scheduleOf")(function* (id: string) {
		const row = yield* findSchedule(id).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return Option.flatMap(row, (found) => Option.fromNullishOr(found.schedule_id));
	});

	const markRead = Effect.fn("Threads.markRead")(function* (id: string, owner: string) {
		// Not updated_at: reading a chat does not move it up the list.
		const rows = yield* sql`update threads set unread = false where id = ${id} and owner = ${owner} and deleted_at is null returning id`;
		return rows.length > 0;
	});

	const rename = Effect.fn("Threads.rename")(function* (id: string, owner: string, title: string) {
		const rows = yield* sql`update threads set title = ${title.trim() || null} where id = ${id} and owner = ${owner} and deleted_at is null returning id`;
		return rows.length > 0;
	});

	const remove = Effect.fn("Threads.remove")(function* (id: string, owner: string) {
		const rows = yield* sql`delete from threads where id = ${id} and owner = ${owner} returning id`;
		return rows.length > 0;
	});

	// Not updated_at: a restored chat goes back to its place in the list.
	const trash = Effect.fn("Threads.trash")(function* (id: string, owner: string) {
		const rows = yield* sql`update threads set deleted_at = now() where id = ${id} and owner = ${owner} and deleted_at is null returning id`;
		return rows.length > 0;
	});

	const restore = Effect.fn("Threads.restore")(function* (id: string, owner: string) {
		const rows = yield* sql`update threads set deleted_at = null where id = ${id} and owner = ${owner} and deleted_at is not null returning id`;
		return rows.length > 0;
	});

	const findTrash = SqlSchema.findOneOption({
		Request: Schema.String,
		Result: TrashRow,
		execute: (id) => sql`select deleted_at from threads where id = ${id}`,
	});

	const inTrash = Effect.fn("Threads.inTrash")(function* (id: string) {
		const row = yield* findTrash(id).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return Option.isSome(row) && row.value.deleted_at !== null;
	});

	const findTrashed = SqlSchema.findAll({
		Request: Schema.String,
		Result: TrashedRow,
		execute: (owner) => sql`
			select id, title, first_text as first, deleted_at from threads
			where owner = ${owner} and deleted_at is not null
			order by deleted_at desc limit 200`,
	});

	const trashed = Effect.fn("Threads.trashed")(function* (owner: string) {
		const rows = yield* findTrashed(owner).pipe(Effect.catchTags({ SchemaError: Effect.die }));
		return rows.map((row): TrashedThread => ({
			id: row.id,
			title: row.title || nameFromFirstMessage(row.first),
			trashedAt: row.deleted_at.toISOString(),
			deletesAt: new Date(row.deleted_at.getTime() + TRASH_DAYS * 86_400_000).toISOString(),
		}));
	});

	const findExpired = SqlSchema.findAll({
		Request: Schema.Void,
		Result: ThreadOfOwner,
		execute: () => sql`
			select id, owner from threads
			where deleted_at is not null and deleted_at <= now() - make_interval(days => ${TRASH_DAYS})
			order by deleted_at limit 100`,
	});

	const expired = findExpired(undefined).pipe(Effect.catchTags({ SchemaError: Effect.die }), Effect.withSpan("Threads.expired"));

	return Threads.of({
		migrate,
		load,
		loadJson,
		version,
		owner,
		meta,
		loadWithMeta,
		workspaceOf,
		save,
		update,
		list,
		createScheduled,
		scheduleOf,
		markRead,
		rename,
		remove,
		trash,
		restore,
		inTrash,
		trashed,
		expired,
	});
});

export const layer = Layer.effect(Threads, make);
