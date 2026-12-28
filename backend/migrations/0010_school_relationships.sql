-- Enforce the same-school relationship where the original foreign key checks only the ID.

CREATE TRIGGER sessions_school_insert
BEFORE INSERT ON sessions
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;

CREATE TRIGGER sessions_school_update
BEFORE UPDATE OF school_id, user_id ON sessions
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.user_id AND school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;

CREATE TRIGGER classes_school_insert
BEFORE INSERT ON classes
WHEN (NEW.grade_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM grades WHERE id = NEW.grade_id AND school_id = NEW.school_id))
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;

CREATE TRIGGER classes_school_update
BEFORE UPDATE OF school_id, grade_id ON classes
WHEN (NEW.grade_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM grades WHERE id = NEW.grade_id AND school_id = NEW.school_id))
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;

CREATE TRIGGER students_school_insert
BEFORE INSERT ON students
WHEN (NEW.grade_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM grades WHERE id = NEW.grade_id AND school_id = NEW.school_id))
  OR (NEW.class_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM classes WHERE id = NEW.class_id AND school_id = NEW.school_id))
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;

CREATE TRIGGER students_school_update
BEFORE UPDATE OF school_id, grade_id, class_id ON students
WHEN (NEW.grade_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM grades WHERE id = NEW.grade_id AND school_id = NEW.school_id))
  OR (NEW.class_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM classes WHERE id = NEW.class_id AND school_id = NEW.school_id))
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;

CREATE TRIGGER teacher_class_assignments_school_insert
BEFORE INSERT ON teacher_class_assignments
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.teacher_id AND school_id = NEW.school_id)
  OR NOT EXISTS (SELECT 1 FROM classes WHERE id = NEW.class_id AND school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;

CREATE TRIGGER teacher_class_assignments_school_update
BEFORE UPDATE OF school_id, teacher_id, class_id ON teacher_class_assignments
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.teacher_id AND school_id = NEW.school_id)
  OR NOT EXISTS (SELECT 1 FROM classes WHERE id = NEW.class_id AND school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;

CREATE TRIGGER attendance_sessions_school_insert
BEFORE INSERT ON attendance_sessions
WHEN NOT EXISTS (SELECT 1 FROM classes WHERE id = NEW.class_id AND school_id = NEW.school_id)
  OR NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.submitted_by AND school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;

CREATE TRIGGER attendance_sessions_school_update
BEFORE UPDATE OF school_id, class_id, submitted_by ON attendance_sessions
WHEN NOT EXISTS (SELECT 1 FROM classes WHERE id = NEW.class_id AND school_id = NEW.school_id)
  OR NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.submitted_by AND school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;

CREATE TRIGGER attendance_records_school_insert
BEFORE INSERT ON attendance_records
WHEN NOT EXISTS (SELECT 1 FROM attendance_sessions WHERE id = NEW.session_id AND school_id = NEW.school_id)
  OR NOT EXISTS (SELECT 1 FROM students WHERE id = NEW.student_id AND school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;

CREATE TRIGGER attendance_records_school_update
BEFORE UPDATE OF school_id, session_id, student_id ON attendance_records
WHEN NOT EXISTS (SELECT 1 FROM attendance_sessions WHERE id = NEW.session_id AND school_id = NEW.school_id)
  OR NOT EXISTS (SELECT 1 FROM students WHERE id = NEW.student_id AND school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;

CREATE TRIGGER attendance_changes_school_insert
BEFORE INSERT ON attendance_changes
WHEN NOT EXISTS (SELECT 1 FROM attendance_records WHERE id = NEW.record_id AND school_id = NEW.school_id)
  OR NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.changed_by AND school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;

CREATE TRIGGER attendance_changes_school_update
BEFORE UPDATE OF school_id, record_id, changed_by ON attendance_changes
WHEN NOT EXISTS (SELECT 1 FROM attendance_records WHERE id = NEW.record_id AND school_id = NEW.school_id)
  OR NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.changed_by AND school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;

CREATE TRIGGER teacher_period_attendance_school_insert
BEFORE INSERT ON teacher_period_attendance
WHEN NOT EXISTS (SELECT 1 FROM classes WHERE id = NEW.class_id AND school_id = NEW.school_id)
  OR NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.submitted_by AND school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;

CREATE TRIGGER teacher_period_attendance_school_update
BEFORE UPDATE OF school_id, class_id, submitted_by ON teacher_period_attendance
WHEN NOT EXISTS (SELECT 1 FROM classes WHERE id = NEW.class_id AND school_id = NEW.school_id)
  OR NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.submitted_by AND school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;

CREATE TRIGGER privacy_requests_school_insert
BEFORE INSERT ON privacy_requests
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.requester_id AND school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;

CREATE TRIGGER privacy_requests_school_update
BEFORE UPDATE OF school_id, requester_id ON privacy_requests
WHEN NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.requester_id AND school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'school_relationship_mismatch');
END;
