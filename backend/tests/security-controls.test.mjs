import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";

function migration(db, name) {
  db.exec(readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8"));
}

test("a full rate-limit bucket rejects further attempts and the next window opens", () => {
  const db = new DatabaseSync(":memory:");
  migration(db,"0006_request_limits.sql");
  const reserve = db.prepare(`INSERT INTO request_limits VALUES(?,?,1)
    ON CONFLICT(fingerprint,bucket) DO UPDATE SET attempts=attempts+1 WHERE attempts<?
    RETURNING attempts`);
  assert.equal(reserve.get("login",10,2).attempts,1);
  assert.equal(reserve.get("login",10,2).attempts,2);
  assert.equal(reserve.get("login",10,2),undefined);
  assert.equal(reserve.get("login",11,2).attempts,1);
});

test("locked attendance and stale attendance revisions are rejected by SQLite", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE attendance_sessions (school_id INTEGER);
    CREATE TABLE school_settings (school_id INTEGER, allow_attendance_edit INTEGER);
    INSERT INTO attendance_sessions(school_id) VALUES (1);
    INSERT INTO school_settings VALUES (1,1);`);
  migration(db,"0007_attendance_lock.sql");
  db.exec("UPDATE attendance_sessions SET revision=2");
  assert.throws(() => db.exec("UPDATE attendance_sessions SET revision=2"),/attendance_session_locked/);
  db.exec("UPDATE school_settings SET allow_attendance_edit=0");
  assert.throws(() => db.exec("UPDATE attendance_sessions SET revision=3"),/attendance_session_locked/);
  assert.equal(db.prepare("SELECT revision FROM attendance_sessions").get().revision,2);
});
