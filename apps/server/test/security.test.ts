import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import jwt from "jsonwebtoken";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { openDb } from "../src/db";
import { Repo } from "../src/repo";

function setupWithConfig(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "theplanner-"));
  const config = loadConfig({ DATA_DIR: dir, PORT: "3999", ...env });
  return { config, app: createApp(openDb(":memory:"), config).app };
}

function setup(env: Record<string, string> = {}) {
  return setupWithConfig(env).app;
}

/** The `tp_session=...` part of the Set-Cookie header, ready to send back in a Cookie header. */
function sessionCookie(res: { headers: Record<string, unknown> }): string {
  const cookies = [res.headers["set-cookie"] ?? []].flat() as string[];
  const found = cookies.find(c => c.startsWith("tp_session="));
  if (!found) throw new Error("no session cookie in response");
  return found.split(";")[0];
}

const user = { name: "Sara", email: "sara@example.com", password: "correct horse" };

describe("security headers", () => {
  it("sets the hardening headers on every response", async () => {
    const res = await request(setup()).get("/api/health");
    expect(res.headers["x-powered-by"]).toBeUndefined();
    expect(res.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(res.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["referrer-policy"]).toBeDefined();
    expect(res.headers["permissions-policy"]).toContain("camera=()");
    expect(res.headers["cross-origin-opener-policy"]).toBe("same-origin");
    expect(res.headers["strict-transport-security"]).toBeUndefined();
  });

  it("adds HSTS and Secure cookies only for an https PUBLIC_URL", async () => {
    const app = setup({ PUBLIC_URL: "https://plan.example.com" });
    const res = await request(app).post("/api/auth/signup").send(user);
    expect(res.headers["strict-transport-security"]).toMatch(/max-age=/);
    expect(String(res.headers["set-cookie"])).toMatch(/HttpOnly.*Secure|Secure.*HttpOnly/);
    expect(String(res.headers["set-cookie"])).toMatch(/SameSite=Lax/);
  });

  it("does not add HSTS or the Secure flag over plain http", async () => {
    const res = await request(setup()).post("/api/auth/signup").send(user);
    expect(res.headers["strict-transport-security"]).toBeUndefined();
    expect(String(res.headers["set-cookie"])).toMatch(/HttpOnly/);
    expect(String(res.headers["set-cookie"])).not.toMatch(/Secure/);
  });
});

describe("rate limits and body errors", () => {
  it("rate limits PATCH /auth/me after 30 requests", async () => {
    const app = setup();
    const signup = await request(app).post("/api/auth/signup").send(user);
    const cookie = sessionCookie(signup);
    let last = 0;
    for (let i = 0; i < 31; i++) {
      const res = await request(app).patch("/api/auth/me").set("Cookie", cookie).send({ newPassword: "another pass 1", currentPassword: "wrong" });
      last = res.status;
      if (i < 30) expect(res.status).not.toBe(429);
    }
    expect(last).toBe(429);
  });

  it("returns 415, not 500, for an unsupported charset", async () => {
    const res = await request(setup()).post("/api/auth/login")
      .set("Content-Type", "application/json; charset=latin1").send("{}");
    expect(res.status).toBe(415);
    expect(res.body.error).toBeTruthy();
  });
});

describe("input limits", () => {
  it("rejects bodies over 100kb", async () => {
    const res = await request(setup()).post("/api/auth/login").send({ email: "a@b.co", password: "x".repeat(150_000) });
    expect(res.status).toBe(413);
  });

  it("checks field limits, not body size, for a body just under 100kb", async () => {
    const res = await request(setup()).post("/api/auth/login").send({ email: "a@b.co", password: "x".repeat(90_000) });
    expect(res.status).toBe(400);
  });

  it("rejects over-long fields and passwords over 72 bytes", async () => {
    const app = setup();
    const long = await request(app).post("/api/auth/signup").send({ ...user, name: "x".repeat(81) });
    expect(long.status).toBe(400);
    const pw = await request(app).post("/api/auth/signup").send({ ...user, password: "é".repeat(40) }); // 80 bytes
    expect(pw.status).toBe(400);
    expect(pw.body.error).toMatch(/72/);
    const ok = await request(app).post("/api/auth/signup").send({ ...user, password: "a".repeat(72) });
    expect(ok.status).toBe(201);
  });

  it("rejects a 73-byte signup password and accepts exactly 72 bytes of multi-byte text", async () => {
    const app = setup();
    const tooLong = await request(app).post("/api/auth/signup").send({ ...user, password: "a".repeat(73) });
    expect(tooLong.status).toBe(400);
    const exact = await request(app).post("/api/auth/signup").send({ ...user, password: "é".repeat(36) }); // 72 bytes
    expect(exact.status).toBe(201);
  });

  it("limits task titles, notes, links and arrays", async () => {
    const app = setup();
    const agent = request.agent(app);
    await agent.post("/api/auth/signup").send(user);
    expect((await agent.post("/api/tasks").send({ title: "t".repeat(301), estimate: 1 })).status).toBe(400);
    expect((await agent.post("/api/tasks").send({ title: "t", estimate: 1, notes: "n".repeat(5001) })).status).toBe(400);
    expect((await agent.post("/api/tasks").send({ title: "t", estimate: 1, link: "javascript:alert(1)" })).status).toBe(400);
    expect((await agent.post("/api/tasks").send({ title: "t", estimate: 1, link: "https://example.com/a" })).status).toBe(201);
    expect((await agent.post("/api/habits").send({ title: "h", minutes: 30, days: [0, 1, 2, 3, 4, 5, 6, 0] })).status).toBe(400);
  });

  it("rejects non-web links on tasks and habits, on create and patch, and allows empty and https", async () => {
    const app = setup();
    const agent = request.agent(app);
    await agent.post("/api/auth/signup").send(user);
    const badLinks = ["javascript:alert(1)", "JavaScript:alert(1)", " javascript:alert(1)", "data:text/html,hi", "ftp://example.com", "https://"];
    for (const link of badLinks) {
      expect((await agent.post("/api/tasks").send({ title: "t", estimate: 1, link })).status, link).toBe(400);
      expect((await agent.post("/api/habits").send({ title: "h", minutes: 30, days: [1], link })).status, link).toBe(400);
    }

    const task = await agent.post("/api/tasks").send({ title: "t", estimate: 1, link: "https://example.com/a" });
    expect(task.status).toBe(201);
    expect((await agent.patch(`/api/tasks/${task.body.id}`).send({ link: "javascript:alert(1)" })).status).toBe(400);
    expect((await agent.patch(`/api/tasks/${task.body.id}`).send({ link: "" })).body.link).toBe("");
    expect((await agent.patch(`/api/tasks/${task.body.id}`).send({ link: "http://example.com/b" })).body.link).toBe("http://example.com/b");
    expect((await agent.post("/api/tasks").send({ title: "empty", estimate: 1, link: "" })).status).toBe(201);

    const habit = await agent.post("/api/habits").send({ title: "h", minutes: 30, days: [1], link: "https://example.com/h" });
    expect(habit.status).toBe(201);
    expect((await agent.post("/api/habits").send({ title: "h2", minutes: 30, days: [1], link: "" })).status).toBe(201);
    expect((await agent.patch(`/api/habits/${habit.body.id}`).send({ link: "javascript:alert(1)" })).status).toBe(400);
    expect((await agent.patch(`/api/habits/${habit.body.id}`).send({ link: "" })).body.link).toBe("");
    expect((await agent.patch(`/api/habits/${habit.body.id}`).send({ link: "https://example.com/x" })).status).toBe(200);

    // A rejected patch must not have changed the stored task link.
    const state = await agent.get("/api/state");
    expect(state.body.tasks.find((t: { id: string }) => t.id === task.body.id).link).toBe("http://example.com/b");
  });

  it("lets unchanged legacy links through on patch but rejects a changed bad link", async () => {
    const db = openDb(":memory:");
    const agent = request.agent(createApp(db, loadConfig({ DATA_DIR: mkdtempSync(join(tmpdir(), "theplanner-")), PORT: "3999" })).app);
    await agent.post("/api/auth/signup").send(user);
    const task = await agent.post("/api/tasks").send({ title: "t", estimate: 1 });
    const habit = await agent.post("/api/habits").send({ title: "h", minutes: 30, days: [1] });
    db.prepare("UPDATE tasks SET link = ? WHERE id = ?").run("javascript:alert(1)", task.body.id);
    db.prepare("UPDATE habits SET link = ? WHERE id = ?").run("javascript:alert(1)", habit.body.id);

    const t = await agent.patch(`/api/tasks/${task.body.id}`).send({ title: "renamed", link: "javascript:alert(1)" });
    expect(t.status).toBe(200);
    expect(t.body.title).toBe("renamed");
    expect((await agent.patch(`/api/tasks/${task.body.id}`).send({ link: "javascript:alert(2)" })).status).toBe(400);
    const h = await agent.patch(`/api/habits/${habit.body.id}`).send({ title: "renamed", link: "javascript:alert(1)" });
    expect(h.status).toBe(200);
    expect(h.body.title).toBe("renamed");
    expect((await agent.patch(`/api/habits/${habit.body.id}`).send({ link: "data:text/html,hi" })).status).toBe(400);
    expect((await agent.patch(`/api/habits/${habit.body.id}`).send({ link: "https://example.com" })).status).toBe(200);
    expect((await agent.patch(`/api/tasks/nope`).send({ link: "javascript:alert(1)" })).status).toBe(404);
  });

  it("accepts a different valid https link on a legacy-link task and habit", async () => {
    const db = openDb(":memory:");
    const agent = request.agent(createApp(db, loadConfig({ DATA_DIR: mkdtempSync(join(tmpdir(), "theplanner-")), PORT: "3999" })).app);
    await agent.post("/api/auth/signup").send(user);
    const task = await agent.post("/api/tasks").send({ title: "t", estimate: 1 });
    const habit = await agent.post("/api/habits").send({ title: "h", minutes: 30, days: [1] });
    db.prepare("UPDATE tasks SET link = ? WHERE id = ?").run("javascript:alert(1)", task.body.id);
    db.prepare("UPDATE habits SET link = ? WHERE id = ?").run("javascript:alert(1)", habit.body.id);

    const t = await agent.patch(`/api/tasks/${task.body.id}`).send({ link: "https://example.com/fixed" });
    expect(t.status).toBe(200);
    expect(t.body.link).toBe("https://example.com/fixed");
    const h = await agent.patch(`/api/habits/${habit.body.id}`).send({ link: "https://example.com/fixed" });
    expect(h.status).toBe(200);
    expect(h.body.link).toBe("https://example.com/fixed");
    // Once fixed, the stored value is a web link, so a later bad change is rejected again.
    expect((await agent.patch(`/api/tasks/${task.body.id}`).send({ link: "javascript:alert(2)" })).status).toBe(400);
  });

  it("returns 404 when another user patches a task or habit, even with a bad link", async () => {
    const app = setup();
    const sara = request.agent(app);
    const omar = request.agent(app);
    await sara.post("/api/auth/signup").send(user);
    await omar.post("/api/auth/signup").send({ name: "Omar", email: "omar@example.com", password: "another pass" });
    const task = await sara.post("/api/tasks").send({ title: "t", estimate: 1, link: "https://example.com/a" });
    const habit = await sara.post("/api/habits").send({ title: "h", minutes: 30, days: [1], link: "https://example.com/h" });
    expect(task.status).toBe(201);
    expect(habit.status).toBe(201);

    expect((await omar.patch(`/api/tasks/${task.body.id}`).send({ title: "Mine now" })).status).toBe(404);
    expect((await omar.patch(`/api/tasks/${task.body.id}`).send({ link: "javascript:alert(1)" })).status).toBe(404);
    expect((await omar.patch(`/api/habits/${habit.body.id}`).send({ title: "Mine now" })).status).toBe(404);
    expect((await omar.patch(`/api/habits/${habit.body.id}`).send({ link: "javascript:alert(1)" })).status).toBe(404);

    const state = await sara.get("/api/state");
    expect(state.body.tasks.find((t: { id: string }) => t.id === task.body.id).title).toBe("t");
    expect(state.body.habits.find((h: { id: string }) => h.id === habit.body.id).link).toBe("https://example.com/h");
  });

  it("rejects javascript: and other non-web links on habit create without saving the habit", async () => {
    const app = setup();
    const agent = request.agent(app);
    await agent.post("/api/auth/signup").send(user);
    for (const link of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,hi"]) {
      const res = await agent.post("/api/habits").send({ title: "h", minutes: 30, days: [1], link });
      expect(res.status, link).toBe(400);
      expect(res.body.error).toMatch(/http/);
    }
    const state = await agent.get("/api/state");
    expect(state.body.habits).toHaveLength(0);
  });

  it("caps day overrides at 800 entries", async () => {
    const agent = request.agent(setup());
    await agent.post("/api/auth/signup").send(user);
    const overrides = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${1000 + i}-01-01`, 1]));
    const tooMany = await agent.patch("/api/settings").send({ overrides: overrides(801) });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error).toMatch(/Too many/);
    expect((await agent.patch("/api/settings").send({ overrides: overrides(800) })).status).toBe(200);
  });
});

describe("session invalidation", () => {
  it("kills other sessions on password change and keeps the current one", async () => {
    const app = setup();
    const a = request.agent(app);
    const b = request.agent(app);
    await a.post("/api/auth/signup").send(user);
    await b.post("/api/auth/login").send({ email: user.email, password: user.password });
    expect((await b.get("/api/auth/me")).status).toBe(200);

    const bad = await a.patch("/api/auth/me").send({ currentPassword: "wrong wrong", newPassword: "brand new pass" });
    expect(bad.status).toBe(400);
    expect((await b.get("/api/auth/me")).status).toBe(200);

    const changed = await a.patch("/api/auth/me").send({ currentPassword: user.password, newPassword: "brand new pass" });
    expect(changed.status).toBe(200);
    expect(String(changed.headers["set-cookie"])).toContain("tp_session=");
    expect((await a.get("/api/auth/me")).status).toBe(200);
    expect((await b.get("/api/auth/me")).status).toBe(401);
    expect((await request(app).post("/api/auth/login").send({ email: user.email, password: "brand new pass" })).status).toBe(200);
  });

  it("rejects the old cookie after a password change and accepts the cookie the change returns", async () => {
    const app = setup();
    const signup = await request(app).post("/api/auth/signup").send(user);
    const oldCookie = sessionCookie(signup);

    const wrong = await request(app).patch("/api/auth/me").set("Cookie", oldCookie).send({ currentPassword: "wrong wrong", newPassword: "brand new pass" });
    expect(wrong.status).toBe(400);
    expect(wrong.headers["set-cookie"]).toBeUndefined();
    expect((await request(app).get("/api/auth/me").set("Cookie", oldCookie)).status).toBe(200);

    const changed = await request(app).patch("/api/auth/me").set("Cookie", oldCookie).send({ currentPassword: user.password, newPassword: "brand new pass" });
    expect(changed.status).toBe(200);
    const newCookie = sessionCookie(changed);
    expect(newCookie).not.toBe(oldCookie);

    expect((await request(app).get("/api/auth/me").set("Cookie", oldCookie)).status).toBe(401);
    expect((await request(app).get("/api/state").set("Cookie", oldCookie)).status).toBe(401);
    expect((await request(app).get("/api/auth/me").set("Cookie", newCookie)).status).toBe(200);
    expect((await request(app).get("/api/state").set("Cookie", newCookie)).status).toBe(200);
  });

  it("rejects a password change to more than 72 bytes and leaves the password unchanged", async () => {
    const app = setup();
    const agent = request.agent(app);
    await agent.post("/api/auth/signup").send(user);

    const ascii = await agent.patch("/api/auth/me").send({ currentPassword: user.password, newPassword: "a".repeat(73) });
    expect(ascii.status).toBe(400);
    expect(ascii.body.error).toMatch(/72/);
    const multiByte = await agent.patch("/api/auth/me").send({ currentPassword: user.password, newPassword: "é".repeat(37) }); // 74 bytes
    expect(multiByte.status).toBe(400);
    expect(multiByte.body.error).toMatch(/72/);

    expect((await request(app).post("/api/auth/login").send({ email: user.email, password: user.password })).status).toBe(200);
    const exact = await agent.patch("/api/auth/me").send({ currentPassword: user.password, newPassword: "é".repeat(36) }); // 72 bytes
    expect(exact.status).toBe(200);
    expect((await request(app).post("/api/auth/login").send({ email: user.email, password: "é".repeat(36) })).status).toBe(200);
  });

  it("does not bump sessions on a name-only change, and deleted accounts lose access", async () => {
    const app = setup();
    const a = request.agent(app);
    const b = request.agent(app);
    await a.post("/api/auth/signup").send(user);
    await b.post("/api/auth/login").send({ email: user.email, password: user.password });
    await a.patch("/api/auth/me").send({ name: "Sara B" });
    expect((await b.get("/api/auth/me")).status).toBe(200);
    expect((await a.delete("/api/auth/me")).status).toBe(204);
    expect((await b.get("/api/auth/me")).status).toBe(401);
  });
});

describe("session tokens", () => {
  const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

  async function signedUp() {
    const { app, config } = setupWithConfig();
    const res = await request(app).post("/api/auth/signup").send(user);
    expect(res.status).toBe(201);
    return { app, config, id: res.body.user.id as string };
  }

  it("accepts a valid HS256 token with the current token version (positive control)", async () => {
    const { app, config, id } = await signedUp();
    const token = jwt.sign({ sub: id, tv: 0 }, config.jwtSecret, { algorithm: "HS256", expiresIn: "1d" });
    expect((await request(app).get("/api/auth/me").set("Cookie", `tp_session=${token}`)).status).toBe(200);
  });

  it("rejects tokens signed with another algorithm, unsigned tokens and tokens with the wrong secret", async () => {
    const { app, config, id } = await signedUp();
    const hs512 = jwt.sign({ sub: id, tv: 0 }, config.jwtSecret, { algorithm: "HS512", expiresIn: "1d" });
    const none = `${b64({ alg: "none", typ: "JWT" })}.${b64({ sub: id, tv: 0, exp: Math.floor(Date.now() / 1000) + 3600 })}.`;
    const wrongSecret = jwt.sign({ sub: id, tv: 0 }, "not-the-real-secret", { algorithm: "HS256", expiresIn: "1d" });
    for (const token of [hs512, none, wrongSecret]) {
      expect((await request(app).get("/api/auth/me").set("Cookie", `tp_session=${token}`)).status).toBe(401);
    }
  });

  it("treats a token without a tv claim as version 0", async () => {
    const { app, config, id } = await signedUp();
    const legacy = jwt.sign({ sub: id }, config.jwtSecret, { algorithm: "HS256", expiresIn: "1d" });
    expect((await request(app).get("/api/auth/me").set("Cookie", `tp_session=${legacy}`)).status).toBe(200);
  });

  it("rejects a token whose tv is older than the user's after a password change", async () => {
    const { app, config, id } = await signedUp();
    const old = jwt.sign({ sub: id, tv: 0 }, config.jwtSecret, { algorithm: "HS256", expiresIn: "1d" });
    const legacy = jwt.sign({ sub: id }, config.jwtSecret, { algorithm: "HS256", expiresIn: "1d" });
    const changed = await request(app).patch("/api/auth/me").set("Cookie", `tp_session=${old}`).send({ currentPassword: user.password, newPassword: "brand new pass" });
    expect(changed.status).toBe(200);
    expect((await request(app).get("/api/auth/me").set("Cookie", `tp_session=${old}`)).status).toBe(401);
    expect((await request(app).get("/api/auth/me").set("Cookie", `tp_session=${legacy}`)).status).toBe(401);
    const current = jwt.sign({ sub: id, tv: 1 }, config.jwtSecret, { algorithm: "HS256", expiresIn: "1d" });
    expect((await request(app).get("/api/auth/me").set("Cookie", `tp_session=${current}`)).status).toBe(200);
  });
});

describe("database upgrade", () => {
  it("adds token_version to an existing database, defaults it to 0 and keeps old tokens working", async () => {
    const dir = mkdtempSync(join(tmpdir(), "theplanner-"));
    const config = loadConfig({ DATA_DIR: dir, PORT: "3999" });
    const file = join(dir, "planner.db");

    // Create an account on the current schema, then roll the file back to the schema from before this change.
    const before = openDb(file);
    const signup = await request(createApp(before, config).app).post("/api/auth/signup").send(user);
    expect(signup.status).toBe(201);
    const id: string = signup.body.user.id;
    before.exec("ALTER TABLE users DROP COLUMN token_version; UPDATE schema_version SET version = 1;");
    before.close();

    const db = openDb(file);
    expect((db.prepare("SELECT version FROM schema_version").get() as { version: number }).version).toBe(2);
    const columns = db.prepare("PRAGMA table_info(users)").all() as { name: string }[];
    expect(columns.map(c => c.name)).toContain("token_version");
    const repo = new Repo(db);
    expect(repo.getUser(id)!.tokenVersion).toBe(0);

    // A token issued before this change has no tv claim and must still work for an untouched user.
    const legacy = jwt.sign({ sub: id }, config.jwtSecret, { algorithm: "HS256", expiresIn: "1d" });
    const app = createApp(db, config).app;
    const me = await request(app).get("/api/auth/me").set("Cookie", `tp_session=${legacy}`);
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe(id);

    // After a password change the same legacy token must stop working.
    const changed = await request(app).patch("/api/auth/me").set("Cookie", `tp_session=${legacy}`).send({ currentPassword: user.password, newPassword: "brand new pass" });
    expect(changed.status).toBe(200);
    expect(repo.getUser(id)!.tokenVersion).toBe(1);
    expect((await request(app).get("/api/auth/me").set("Cookie", `tp_session=${legacy}`)).status).toBe(401);
    db.close();
  });
});
