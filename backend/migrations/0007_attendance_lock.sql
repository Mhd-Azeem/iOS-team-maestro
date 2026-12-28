ALTER TABLE attendance_sessions ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0);

CREATE TRIGGER attendance_session_revision_guard
BEFORE UPDATE OF revision ON attendance_sessions
WHEN NEW.revision <> OLD.revision + 1
  OR EXISTS (
    SELECT 1 FROM school_settings
    WHERE school_id = OLD.school_id AND allow_attendance_edit = 0
  )
BEGIN
  SELECT RAISE(ABORT, 'attendance_session_locked');
END;
