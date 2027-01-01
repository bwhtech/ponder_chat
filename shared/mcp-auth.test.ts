import { describe, expect, it } from "vitest";
import { describeScope, MCP_READ_SCOPE, MCP_TOOLSETS, MCP_WRITE_SCOPE, scopeForMode, visibleScopes } from "./mcp-auth.ts";

describe("shared/mcp-auth", () => {
	it("maps read and write tool modes to their OAuth delegation scopes and exposes canonical toolsets", () => {
		expect(scopeForMode("read")).toBe(MCP_READ_SCOPE);
		expect(scopeForMode("write")).toBe(MCP_WRITE_SCOPE);
		expect(MCP_TOOLSETS).toEqual(["reports", "people", "teams", "config", "skills"]);
	});

	it("describes scopes using the configured white-label app name", () => {
		const readAdmin = describeScope(MCP_READ_SCOPE, "Acme AI", true);
		expect(readAdmin.title).toBe("Read access");
		expect(readAdmin.description).toContain("Acme AI");
		expect(readAdmin.description).not.toContain("Ponder");
		expect(readAdmin.optional).toBe(false);

		const writeAdmin = describeScope(MCP_WRITE_SCOPE, "Acme AI", true);
		expect(writeAdmin.title).toBe("Write access");
		expect(writeAdmin.optional).toBe(true);

		const readUser = describeScope(MCP_READ_SCOPE, "Acme AI", false);
		expect(readUser.description).toContain("Acme AI");
		expect(readUser.description).not.toContain("org admin");

		expect(describeScope("offline_access", "Acme AI", true).title).toBe("Stay connected");
		expect(describeScope("openid", "Acme AI", true).description).toContain("Acme AI");
		expect(describeScope("custom:scope", "Acme AI", false).title).toBe("custom:scope");
	});

	it("hides boilerplate OIDC scopes when resource scopes are present", () => {
		expect(visibleScopes(["openid", "profile", "email", "offline_access", "mcp:read", "mcp:write"])).toEqual(["offline_access", "mcp:read", "mcp:write"]);
		expect(visibleScopes(["openid", "email"])).toEqual(["openid", "email"]);
	});
});
