ALTER TABLE admin_users MODIFY role ENUM('super_admin','general_manager','store_manager','campaign_manager','finance_manager','support_agent') NOT NULL;
ALTER TABLE admin_role_sessions MODIFY role ENUM('super_admin','general_manager','store_manager','campaign_manager','finance_manager','support_agent') NOT NULL;
-- Keep legacy super_admin values intact. Application code maps them to general_manager.
-- This preserves the previous application role on rollback; only pending role sessions are cleared.
DELETE FROM admin_role_sessions;
ALTER TABLE store_admin_sessions MODIFY step ENUM('create_title','create_description','create_photo','edit_title','edit_description','edit_photo','category_create_title','category_edit_title','category_edit_description','category_edit_photo','category_edit_caption','store_home_poster_photo','store_home_poster_caption','store_installments_poster_photo','store_installments_poster_caption') NOT NULL;
