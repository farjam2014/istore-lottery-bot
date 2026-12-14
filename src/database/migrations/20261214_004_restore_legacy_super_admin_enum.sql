-- Preserve the historical 20261214_003 migration checksum.
-- Re-add the legacy enum label for controlled compatibility; do not rewrite role rows.
ALTER TABLE admin_users MODIFY role ENUM('super_admin','general_manager','store_manager','campaign_manager','finance_manager','support_agent') NOT NULL;
ALTER TABLE admin_role_sessions MODIFY role ENUM('super_admin','general_manager','store_manager','campaign_manager','finance_manager','support_agent') NOT NULL;
