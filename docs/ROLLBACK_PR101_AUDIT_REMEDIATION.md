# PR #101 audit remediation — rollback notes

The role migration retains the legacy `super_admin` enum value and does not rewrite existing administrator rows. The application maps legacy `super_admin` rows to the operational `general_manager` permission set. Only IDs configured through `BOT_ADMIN_IDS` are `system_owner` identities.

## Application rollback

Before rolling application code back to a version that does not understand `general_manager` or `store_manager`, rehearse the following on a disposable database copy. Review the affected account list first.

```sql
SELECT telegram_user_id, role, is_active
FROM admin_users
WHERE role IN ('general_manager', 'store_manager');

UPDATE admin_users SET role='super_admin' WHERE role='general_manager';
UPDATE admin_users SET is_active=0 WHERE role='store_manager';
```

Store managers did not exist in the previous application; do not silently promote them. Reassign them deliberately or keep the new application deployed until access is reconciled.

MySQL DDL is not transactionally reversible. This application rollback does not reverse storefront schema changes. Any schema rollback must be separately designed and rehearsed on a disposable copy. Never run the recovery SQL on production without explicit approval.
