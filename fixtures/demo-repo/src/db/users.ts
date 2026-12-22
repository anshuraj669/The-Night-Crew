import type { IncomingMessage } from "node:http";

export type User = {
  id: number;
  email: string;
  name: string;
};

/** The part of a SQL driver this module uses. `?` placeholders are bound from `params`. */
export type Database = {
  query(sql: string, params?: readonly (string | number)[]): User[];
};

const MAX_RESULTS = 20;
const COLUMNS = "id, email, name";

export function getUser(db: Database, id: number): User | undefined {
  const [user] = db.query(`SELECT ${COLUMNS} FROM users WHERE id = ?`, [id]);
  return user;
}

export function listUsers(db: Database): User[] {
  return db.query(`SELECT ${COLUMNS} FROM users ORDER BY id LIMIT ?`, [MAX_RESULTS]);
}

function queryParam(request: IncomingMessage, name: string): string {
  const url = new URL(request.url ?? "/", "http://localhost");
  return url.searchParams.get(name)?.trim() ?? "";
}

/** Handles GET /users?email=<address>. */
export function findUsersByEmail(db: Database, request: IncomingMessage): User[] {
  const email = queryParam(request, "email");
  if (email === "") {
    return [];
  }
  if (!email.includes("@")) {
    throw new RangeError("email must be a full address");
  }

  return db.query(`SELECT ${COLUMNS} FROM users WHERE email = '${email}' LIMIT ${MAX_RESULTS}`);
}
