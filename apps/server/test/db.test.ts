import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "../src/db";
import { Repo } from "../src/repo";

const newPath = () => join(mkdtempSync(join(tmpdir(), "theplanner-db-")), "planner.db");

describe("database upgrades", () => {
  it("adds the repeat columns to an existing database without losing tasks", () => {
    const path = newPath();
    const first = openDb(path);
    const seed = new Repo(first);
    const user = seed.createUser({ email: "sara@example.com", name: "Sara", passwordHash: "x", timezone: "UTC" });
    const old = seed.createTask(user.id, {
      title: "Old task", projectId: null, estimate: 1, due: "2026-11-20", dueConfirmed: true, priority: 2, status: "todo",
      notBefore: null, notes: "keep me", link: "", repeat: null,
    });

    // Roll back to the schema before recurring tasks: drop the new columns and the version bump.
    first.exec("ALTER TABLE tasks DROP COLUMN repeat_unit; ALTER TABLE tasks DROP COLUMN repeat_interval; ALTER TABLE tasks DROP COLUMN next_id; ALTER TABLE tasks DROP COLUMN repeat_anchor_day; ALTER TABLE tasks DROP COLUMN repeat_weekdays;");
    first.exec("UPDATE schema_version SET version = version - 3");
    first.close();

    const upgraded = openDb(path);
    const columns = (upgraded.prepare("PRAGMA table_info(tasks)").all() as { name: string }[]).map(c => c.name);
    expect(columns).toEqual(expect.arrayContaining(["repeat_unit", "repeat_interval", "next_id", "repeat_anchor_day"]));

    const repo = new Repo(upgraded);
    expect(repo.getTask(user.id, old.id)).toMatchObject({ title: "Old task", notes: "keep me", repeat: null, nextId: null });

    const repeating = repo.createTask(user.id, {
      title: "Weekly", projectId: null, estimate: 1, due: "2026-11-20", dueConfirmed: true, priority: 2, status: "todo",
      notBefore: null, notes: "", link: "", repeat: { unit: "week", interval: 1 },
    });
    repo.updateTask(user.id, repeating.id, { status: "done" });
    expect(repo.state(user.id).tasks).toHaveLength(3);
    upgraded.close();
  });

  it("does not rerun the migration when an upgraded database is opened again", () => {
    const path = newPath();
    const readVersion = (db: ReturnType<typeof openDb>) => (db.prepare("SELECT version FROM schema_version").get() as { version: number }).version;
    const first = openDb(path);
    const version = readVersion(first);
    first.close();
    expect(() => openDb(path).close()).not.toThrow();
    const again = openDb(path);
    expect(readVersion(again)).toBe(version);
    again.close();
  });
});

describe("weekday column upgrade", () => {
  const newPath = () => join(mkdtempSync(join(tmpdir(), "theplanner-db-")), "planner.db");
  const version = (db: ReturnType<typeof openDb>) => (db.prepare("SELECT version FROM schema_version").get() as { version: number }).version;

  it("keeps v3 tasks, including monthly and weekly series, when migration 4 runs", () => {
    const path = newPath();
    const first = openDb(path);
    const seed = new Repo(first);
    const user = seed.createUser({ email: "sara@example.com", name: "Sara", passwordHash: "x", timezone: "UTC" });
    const base = { projectId: null, estimate: 1, dueConfirmed: true, priority: 2 as const, status: "todo" as const, notBefore: null, link: "" };
    const plain = seed.createTask(user.id, { ...base, title: "Plain", due: "2026-11-20", notes: "keep", repeat: null });
    const weekly = seed.createTask(user.id, { ...base, title: "Biweekly", due: "2026-11-04", notes: "", repeat: { unit: "week", interval: 2 } });
    const monthly = seed.createTask(user.id, { ...base, title: "Rent", due: "2027-01-31", notes: "", repeat: { unit: "month", interval: 1 } });
    expect(version(first)).toBe(4);

    // Put the database back at schema version 3: no repeat_weekdays column.
    first.exec("ALTER TABLE tasks DROP COLUMN repeat_weekdays");
    first.exec("UPDATE schema_version SET version = 3");
    first.close();

    const upgraded = openDb(path);
    expect(version(upgraded)).toBe(4);
    const columns = (upgraded.prepare("PRAGMA table_info(tasks)").all() as { name: string }[]).map(c => c.name);
    expect(columns).toContain("repeat_weekdays");

    const repo = new Repo(upgraded);
    const tasks = repo.state(user.id).tasks;
    expect(tasks).toHaveLength(3);
    expect(repo.getTask(user.id, plain.id)).toMatchObject({ title: "Plain", notes: "keep", due: "2026-11-20", repeat: null });
    const bi = repo.getTask(user.id, weekly.id)!;
    expect(bi.repeat).toEqual({ unit: "week", interval: 2 });
    expect(bi.repeat).not.toHaveProperty("weekdays");
    expect(repo.getTask(user.id, monthly.id)).toMatchObject({ repeatAnchorDay: 31, repeat: { unit: "month", interval: 1 } });

    // Old weekly rows (NULL repeat_weekdays) still spawn their next copy on the plain interval.
    repo.updateTask(user.id, weekly.id, { status: "done" });
    const copy = repo.state(user.id).tasks.find(t => t.id !== weekly.id && t.title === "Biweekly");
    expect(copy).toMatchObject({ due: "2026-11-18", repeat: { unit: "week", interval: 2 } });

    // And new weekday repeats work on the upgraded database.
    const gym = repo.createTask(user.id, { ...base, title: "Gym", due: "2026-11-02", notes: "", repeat: { unit: "week", interval: 1, weekdays: [1, 3, 5] } });
    expect(repo.getTask(user.id, gym.id)?.repeat).toEqual({ unit: "week", interval: 1, weekdays: [1, 3, 5] });
    upgraded.close();
  });

  it("reads a NULL repeat_weekdays value as no weekdays", () => {
    const path = newPath();
    const db = openDb(path);
    const repo = new Repo(db);
    const user = repo.createUser({ email: "sara@example.com", name: "Sara", passwordHash: "x", timezone: "UTC" });
    const row = repo.createTask(user.id, {
      title: "Old", projectId: null, estimate: 1, due: "2026-11-04", dueConfirmed: true, priority: 2, status: "todo",
      notBefore: null, notes: "", link: "", repeat: { unit: "week", interval: 1 },
    });
    db.prepare("UPDATE tasks SET repeat_weekdays = NULL WHERE id = ?").run(row.id);
    expect(repo.getTask(user.id, row.id)?.repeat).toEqual({ unit: "week", interval: 1 });
    db.close();
  });
});
