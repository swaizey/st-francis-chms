DROP INDEX auth_users_one_super_admin_idx;

CREATE TRIGGER auth_users_super_admin_limit_insert
BEFORE INSERT ON auth_users
WHEN NEW.role = 'super_admin'
BEGIN
  SELECT CASE
    WHEN (SELECT COUNT(*) FROM auth_users WHERE role = 'super_admin') >= 3
    THEN RAISE(ABORT, 'Maximum of three super admins')
  END;
END;

CREATE TRIGGER auth_users_super_admin_limit_update
BEFORE UPDATE OF role ON auth_users
WHEN NEW.role = 'super_admin' AND OLD.role <> 'super_admin'
BEGIN
  SELECT CASE
    WHEN (SELECT COUNT(*) FROM auth_users WHERE role = 'super_admin') >= 3
    THEN RAISE(ABORT, 'Maximum of three super admins')
  END;
END;
