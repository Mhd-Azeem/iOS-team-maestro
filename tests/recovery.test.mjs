import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,readdirSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {backup,DatabaseSync} from "node:sqlite";

test("an isolated backup restores school approvals and attendance history", async () => {
  const folder = mkdtempSync(join(tmpdir(),"maestro-recovery-"));
  const source = new DatabaseSync(":memory:");
  let restored;
  try {
    const migrations = new URL("../backend/migrations/",import.meta.url);
    for (const file of readdirSync(migrations).filter(name=>name.endsWith(".sql")).sort()) {
      source.exec(readFileSync(new URL(file,migrations),"utf8"));
    }
    source.exec(`
      INSERT INTO schools(id,name,verification_status)
        VALUES(1,'Approved School','APPROVED'),(2,'Pending School','PENDING');
      INSERT INTO users(id,school_id,full_name,username,password_hash,password_salt,role)
        VALUES(1,1,'Fixture Teacher','fixture','fixture','fixture','TEACHER');
      INSERT INTO grades(id,school_id,name) VALUES(1,1,'Grade 5');
      INSERT INTO classes(id,school_id,grade_id,name,display_name) VALUES(1,1,1,'A','5-A');
      INSERT INTO students(id,school_id,admission_number,full_name,class_id)
        VALUES(1,1,'1','Fixture Student',1);
      INSERT INTO attendance_sessions(id,school_id,class_id,date,submitted_by)
        VALUES(1,1,1,'2026-01-10',1);
      INSERT INTO attendance_records(id,school_id,session_id,student_id,status)
        VALUES(1,1,1,1,'PRESENT');
      INSERT INTO attendance_changes(school_id,record_id,old_status,new_status,changed_by,reason)
        VALUES(1,1,'ABSENT','PRESENT',1,'Fixture correction');
    `);
    assert.throws(() => source.exec(`
      INSERT INTO attendance_records(school_id,session_id,student_id,status)
        VALUES(2,1,1,'ABSENT');
    `),/school_relationship_mismatch/);
    const file = join(folder,"backup.sqlite");
    await backup(source,file);
    restored = new DatabaseSync(file,{readOnly:true});
    assert.deepEqual(restored.prepare("PRAGMA foreign_key_check").all(),[]);
    assert.equal(restored.prepare("SELECT verification_status FROM schools WHERE id=2").get().verification_status,"PENDING");
    assert.equal(restored.prepare("SELECT status FROM attendance_records WHERE school_id=1").get().status,"PRESENT");
    assert.equal(restored.prepare("SELECT reason FROM attendance_changes WHERE school_id=1").get().reason,"Fixture correction");
    assert.equal(restored.prepare("SELECT count(*) AS count FROM attendance_records WHERE school_id=2").get().count,0);
  } finally {
    restored?.close();
    source.close();
    rmSync(folder,{recursive:true,force:true});
  }
});
