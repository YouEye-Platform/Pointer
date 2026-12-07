import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AuthUser } from "../middleware/auth";

process.env.DATABASE_URL ||= "postgresql:///pointer_unit_test";
process.env.JWT_SECRET ||= "test-secret-do-not-use-in-prod";
process.env.ENCRYPTION_SECRET ||= "test-encryption-secret-do-not-use-in-prod";
process.env.CORS_ORIGIN ||= "http://webui.example.test";

const admin: AuthUser = {
  ownerUserId: "usr_admin",
  id: "usr_admin",
  email: "admin@example.test",
  name: "Admin",
  mode: "local",
  role: "admin",
  permissions: ["*"],
  requestId: "validation-errors-test",
};

// Management routes answer an invalid body with 400 and the flattened
// validation error. These bodies are what clients see; their shape must not
// change when the validation library changes.
describe("management validation errors", () => {
  test("an invalid settings change keeps its exact 400 body", async () => {
    const { default: adminRoutes } = await import("./admin");
    const app = new Hono<{ Variables: { user: AuthUser } }>();
    app.use("*", async (c, next) => {
      c.set("user", admin);
      await next();
    });
    app.route("/api/admin", adminRoutes);

    const response = await app.request("http://pointer.test/api/admin/settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ settings: {} }),
    });

    expect(response.status).toBe(400);
    expect(await response.text()).toBe(
      '{"error":{"formErrors":[],"fieldErrors":{"settings":["At least one setting is required"]}}}',
    );
  });

  test("an invalid registration names every failing field once", async () => {
    const { createStandaloneApp } = await import("../app");
    const response = await createStandaloneApp().request("http://pointer.test/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "not-an-address", name: "", password: "short" }),
    });

    expect(response.status).toBe(400);
    const body = await response.json() as {
      error: { formErrors: unknown[]; fieldErrors: Record<string, unknown[]> };
    };
    expect(Object.keys(body)).toEqual(["error"]);
    expect(Object.keys(body.error)).toEqual(["formErrors", "fieldErrors"]);
    expect(body.error.formErrors).toEqual([]);
    expect(Object.keys(body.error.fieldErrors).sort()).toEqual(["email", "name", "password"]);
    for (const messages of Object.values(body.error.fieldErrors)) {
      expect(messages).toHaveLength(1);
      expect(typeof messages[0]).toBe("string");
    }
  });
});
