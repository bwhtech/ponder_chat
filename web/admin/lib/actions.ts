import { dialog, toast } from "frappe-ui";
import { brandName } from "../../brand";
import { admin, unwrap, type Person } from "../api";
import { refreshCounts } from "../store";

/**
 * The menu of actions for one person, shared by the people list and the person page.
 * `changed` runs after an action, so the page loads the person again. `removed` runs
 * after an invite is cancelled, so a page about that person can leave. `giveExtra` adds
 * "Give extra credits today" (the person page has it).
 */
type Handlers = {
	openCredits: (person: Person) => void;
	changed: () => void;
	removed?: () => void;
	giveExtra?: (person: Person) => void;
	/** Signed-in sessions, when the page knows them, for the sign-out message. */
	sessions?: number;
	/** Adds "Admin activity": the activity log for this person (the person page has it). */
	activity?: (person: Person) => void;
};

export function personActions(person: Person, handlers: Handlers) {
	const setCredits = { label: "Set daily credits", icon: "lucide-gauge", onClick: () => handlers.openCredits(person) };
	const activity = handlers.activity;
	const activityAction = activity ? [{ label: "Admin activity", icon: "lucide-history", onClick: () => activity(person) }] : [];
	if (person.status === "invited") {
		return [
			setCredits,
			{ label: "Email the invite again", icon: "lucide-send", onClick: () => void emailInvite(person) },
			...activityAction,
			{ label: "Cancel invite", icon: "lucide-x", theme: "red" as const, onClick: () => cancelInvite(person, handlers) },
		];
	}
	const roleAction =
		person.role === "admin"
			? { label: "Remove admin role", icon: "lucide-shield-off", onClick: () => setRole(person, "user", handlers) }
			: { label: "Make admin", icon: "lucide-shield", onClick: () => setRole(person, "admin", handlers) };
	const banAction =
		person.status === "banned"
			? { label: "Unban", icon: "lucide-undo-2", onClick: () => void unban(person, handlers) }
			: { label: "Ban", icon: "lucide-ban", theme: "red" as const, onClick: () => ban(person, handlers) };
	const giveExtra = handlers.giveExtra;
	const unlinkAction = person.microsoft ? [{ label: "Unlink Microsoft account", icon: "lucide-unlink", onClick: () => unlinkMicrosoft(person, handlers) }] : [];
	return [
		setCredits,
		...(giveExtra ? [{ label: "Give extra credits today", icon: "lucide-plus", onClick: () => giveExtra(person) }] : []),
		roleAction,
		{ label: "Sign out everywhere", icon: "lucide-log-out", onClick: () => signOutEverywhere(person, handlers) },
		...unlinkAction,
		...activityAction,
		banAction,
	];
}

/** The admin API for one person, and its address. */
const one = admin.people[":id"];
const byId = (person: Person) => ({ param: { id: encodeURIComponent(person.id) } });
const byEmail = (person: Person) => ({ param: { email: encodeURIComponent(person.email) } });

async function emailInvite(person: Person) {
	try {
		await unwrap(admin.invites[":email"].send.$post(byEmail(person)));
		toast.success(`Sent to ${person.email}`);
	} catch (e) {
		toast.error((e as Error).message);
	}
}

function cancelInvite(person: Person, handlers: Handlers) {
	dialog.danger({
		title: `Cancel the invite for ${person.email}?`,
		message: "They won't be able to sign in, and their team and workspace invites are cancelled too. You can invite them again later.",
		confirmLabel: "Cancel invite",
		cancelLabel: "Keep",
		onConfirm: async () => {
			await unwrap(admin.invites[":email"].$delete(byEmail(person)));
			toast.success("Invite cancelled");
			void refreshCounts();
			if (handlers.removed) handlers.removed();
			else handlers.changed();
		},
	});
}

function setRole(person: Person, role: "admin" | "user", handlers: Handlers) {
	dialog.confirm({
		title: role === "admin" ? `Make ${person.name} an admin?` : `Remove ${person.name}'s admin role?`,
		message: role === "admin" ? "Admins can open this page, invite and ban people, and change credits." : "They keep using the chat, but can no longer open this page.",
		confirmLabel: role === "admin" ? "Make admin" : "Remove admin role",
		onConfirm: async () => {
			await unwrap(one.role.$put({ ...byId(person), json: { role } }));
			toast.success(role === "admin" ? `${person.name} is now an admin` : `${person.name} is no longer an admin`);
			handlers.changed();
		},
	});
}

function signOutEverywhere(person: Person, handlers: Handlers) {
	const sessions = handlers.sessions;
	const what = sessions === undefined ? "all their sessions" : `their ${sessions} session${sessions === 1 ? "" : "s"}`;
	dialog.confirm({
		title: `Sign ${person.name} out everywhere?`,
		message: `This ends ${what}. They can sign in again with a new link or code.`,
		confirmLabel: "Sign out",
		onConfirm: async () => {
			await unwrap(one["sign-out"].$post(byId(person)));
			toast.success(`${person.name} is signed out`);
			handlers.changed();
		},
	});
}

/** For a person whose Microsoft account the directory made again: sign-in refuses the new one until the old one is unlinked (server/auth/microsoft.ts). */
function unlinkMicrosoft(person: Person, handlers: Handlers) {
	dialog.confirm({
		title: `Unlink ${person.name}'s Microsoft account?`,
		message: `Their next sign-in with Microsoft links the account that shows ${person.email}. Do this when their Microsoft account was made again and ${brandName.value} refuses it.`,
		confirmLabel: "Unlink",
		onConfirm: async () => {
			await unwrap(one.microsoft.$delete(byId(person)));
			toast.success(`Unlinked ${person.name}'s Microsoft account`);
			handlers.changed();
		},
	});
}

function ban(person: Person, handlers: Handlers) {
	dialog.prompt({
		title: `Ban ${person.name}?`,
		message: "They are signed out everywhere and cannot sign in until you unban them. Their chats are kept.",
		theme: "red",
		confirmLabel: "Ban",
		fields: [
			{ name: "reason", label: "Reason", description: "Only admins see this.", type: "text" },
			{
				name: "until",
				label: "For how long",
				type: "select",
				defaultValue: "forever",
				options: [
					{ label: "Until I unban them", value: "forever" },
					{ label: "1 day", value: "1" },
					{ label: "7 days", value: "7" },
					{ label: "30 days", value: "30" },
				],
			},
		],
		onConfirm: async ({ values }) => {
			const days = values.until === "forever" ? null : Number(values.until);
			await unwrap(one.ban.$post({ ...byId(person), json: { reason: String(values.reason ?? ""), days } }));
			toast.success(`${person.name} is banned`);
			handlers.changed();
		},
	});
}

async function unban(person: Person, handlers: Handlers) {
	try {
		await unwrap(one.unban.$post(byId(person)));
		toast.success(`${person.name} can sign in again`);
		handlers.changed();
	} catch (e) {
		toast.error((e as Error).message);
	}
}
