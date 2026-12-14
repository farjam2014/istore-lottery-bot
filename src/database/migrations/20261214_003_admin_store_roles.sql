ALTER TABLE admin_users MODIFY role ENUM('super_admin','store_manager','campaign_manager','finance_manager','support_agent') NOT NULL;
ALTER TABLE admin_role_sessions MODIFY role ENUM('super_admin','store_manager','campaign_manager','finance_manager','support_agent') NOT NULL;
