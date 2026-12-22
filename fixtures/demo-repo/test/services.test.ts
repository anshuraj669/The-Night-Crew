import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { findUsersByEmail, getUser, listUsers, type Database, type User } from "../src/db/users.js";
import { buildUrl, fetchText } from "../src/http/client.js";
import { waitForJob, type JobStatus } from "../src/jobs/poller.js";

function openDatabase(): Database {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, name TEXT)");
  sqlite.exec("INSERT INTO users VALUES (1, 'ada@example.com', 'Ada'), (2, 'bob@example.com', 'Bob')");
  return {
    query: (sql, params = []) => sqlite.prepare(sql).all(...params) as unknown as User[]
  };
}

function get(url: string): IncomingMessage {
  return { url } as IncomingMessage;
}

test("finds users by id and email", () => {
  const db = openDatabase();
  assert.equal(getUser(db, 1)?.name, "Ada");
  assert.equal(listUsers(db).length, 2);
  assert.deepEqual(findUsersByEmail(db, get("/users?email=bob@example.com")).map(({ id }) => id), [2]);
  assert.equal(findUsersByEmail(db, get("/users?email=eve@example.com")).length, 0);
  assert.equal(findUsersByEmail(db, get("/users")).length, 0);
  assert.throws(() => findUsersByEmail(db, get("/users?email=bob")), RangeError);
});

test("builds URLs and reports connection errors", async () => {
  assert.equal(buildUrl({ baseUrl: "https://api.example.com/v1/" }, "users").href, "https://api.example.com/v1/users");
  await assert.rejects(fetchText({ baseUrl: "https://127.0.0.1:1" }, "/"), { code: "ECONNREFUSED" });
});

test("polls until the job finishes", async () => {
  const statuses: JobStatus[] = ["pending", "pending", "done"];
  const check = async (): Promise<JobStatus> => statuses.shift() ?? "failed";
  assert.equal(await waitForJob(check, { maxAttempts: 5, delayMs: 1 }), "done");
});
