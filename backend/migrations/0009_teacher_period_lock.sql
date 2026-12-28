CREATE TRIGGER teacher_period_attendance_edit_guard
BEFORE UPDATE ON teacher_period_attendance
WHEN EXISTS (
  SELECT 1 FROM school_settings
  WHERE school_id = OLD.school_id AND allow_attendance_edit = 0
)
BEGIN
  SELECT RAISE(ABORT, 'attendance_session_locked');
END;
