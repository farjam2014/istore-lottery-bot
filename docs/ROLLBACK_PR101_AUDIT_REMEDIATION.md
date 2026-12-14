# PR #101 audit remediation — rollback notes

Migration `20261214_003_admin_store_roles.sql` converts database-backed `super_admin` rows to `general_manager`. Migration `20261214_004_restore_legacy_super_admin_enum.sql` restores the legacy enum label only; it does not rewrite role rows. The application also maps any remaining legacy `super_admin` row to the operational `general_manager` permission set. Only IDs configured through `BOT_ADMIN_IDS` are `system_owner` identities.

## Application rollback

Before rolling application code back to a version that does not understand `general_manager` or `store_manager`, rehearse the procedure on a disposable database copy. First export and review the exact affected account list:

```sql
SELECT telegram_user_id, role, is_active, added_by
FROM admin_users
WHERE role IN ('super_admin', 'general_manager', 'store_manager')
ORDER BY role, telegram_user_id;
```

**Do not run a blanket `UPDATE` converting every `general_manager` to `super_admin`.** In the older application, `super_admin` may grant management of other administrators and roles; converting all general managers would silently expand privileges beyond the current `system_owner` boundary.

For each account, decide its rollback role individually using an approved account inventory. Only after explicit review, update one named Telegram ID at a time on the disposable copy, for example:

```sql
-- Example only: replace the ID after reviewing and approving that exact account.
UPDATE admin_users
SET role = 'super_admin'
WHERE telegram_user_id = 'APPROVED_TELEGRAM_ID'
  AND role = 'general_manager';

-- Store managers did not exist in the previous application.
-- Keep them disabled unless a separate, documented access decision is approved.
UPDATE admin_users
SET is_active = 0
WHERE telegram_user_id = 'APPROVED_STORE_MANAGER_ID'
  AND role = 'store_manager';
```

Verify the resulting role and active-state inventory after each change. Do not promote store managers or general managers automatically. If an account's prior privileges cannot be established, keep the new application deployed until access is reconciled. Never run recovery SQL on production without explicit approval.

MySQL DDL is not transactionally reversible. This application rollback does not reverse storefront schema changes. Any schema rollback must be separately designed and rehearsed on a disposable copy. Never run the recovery SQL on production without explicit approval.
