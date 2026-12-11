import { UUID } from "../scripts/lib/adapters/plane/ids.js";
import { check, fail } from "./harness.js";
import { type Api, HttpFailure, ROOT } from "./plane-live-support.js";

export const WORKSPACE_PERMISSIONS = `${ROOT}permissions/me/`;
export const workspaceRole = async (api: Api) =>
	(await api.json<{ relation: string }>("GET", WORKSPACE_PERMISSIONS)).relation;

interface Membership {
	id: string;
	member_id: string;
	role: string;
	role_id: string;
}

interface Role {
	id: string;
	namespace: string;
	slug: string;
	is_system: boolean;
	status: string;
}

/** Slice 8 only. The caller has verified both token principals. */
export async function withTemporaryAdmin<T>(
	owner: Api,
	second: Api,
	peerId: string,
	seed: () => Promise<T>,
): Promise<T> {
	check(
		UUID.test(peerId) && (await workspaceRole(owner)) === "owner",
		"the primary key is the sandbox owner",
	);
	const roster = () =>
		owner.list<Membership>(`${ROOT}members/`, {
			fields: "id,member_id,role,role_id",
			member_id: peerId,
		});
	const [rows, rolePage] = await Promise.all([
		roster(),
		owner.json<{ data: Role[]; next: unknown }>(
			"GET",
			`${ROOT}roles/`,
			undefined,
			{
				namespace: "workspace",
				is_system: true,
				slug: "admin",
				fields: "id,namespace,slug,is_system,status",
				per_page: 2,
			},
		),
	]);
	const [row] = rows;
	if (
		rows.length !== 1 ||
		row.member_id !== peerId ||
		row.role !== "member" ||
		!UUID.test(row.id) ||
		!UUID.test(row.role_id) ||
		(await workspaceRole(second)) !== "member"
	)
		fail(
			"Cannot prove the second account is a member or safely restore its original role; no role changed",
		);
	const [admin] = rolePage.data;
	if (
		rolePage.data.length !== 1 ||
		rolePage.next != null ||
		admin.namespace !== "workspace" ||
		admin.slug !== "admin" ||
		admin.is_system !== true ||
		admin.status !== "active" ||
		!UUID.test(admin.id) ||
		admin.id === row.role_id
	)
		fail(
			"Cannot identify a unique active workspace admin role; no role changed",
		);
	const patch = (role_id: string) =>
		owner.json("PATCH", `${ROOT}members/${row.id}/`, { role_id });
	const verify = async (expected: "admin" | "member", roleId: string) => {
		const [actual, members] = await Promise.all([
			workspaceRole(second),
			roster(),
		]);
		check(
			actual === expected &&
				members.length === 1 &&
				members[0].id === row.id &&
				members[0].member_id === peerId &&
				members[0].role === expected &&
				members[0].role_id === roleId,
			`second account verified as ${expected} in the sandbox roster and effective permissions`,
		);
	};
	// A lost response may hide a successful PATCH. Restore unless Plane
	// explicitly rejected the promotion; always verify the effective role.
	let restore = true;
	try {
		try {
			await patch(admin.id);
		} catch (error) {
			if (
				error instanceof HttpFailure &&
				error.status >= 400 &&
				error.status < 500
			)
				restore = false;
			throw new Error(
				`Plane API could not promote the sandbox member: ${String(error)}`,
			);
		}
		await verify("admin", admin.id);
		return await seed();
	} finally {
		try {
			if (restore) await patch(row.role_id);
		} finally {
			await verify("member", row.role_id);
		}
	}
}
