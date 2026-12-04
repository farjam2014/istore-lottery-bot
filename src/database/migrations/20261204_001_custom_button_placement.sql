ALTER TABLE bot_menu_buttons
  ADD COLUMN placement ENUM('after_lottery','bottom') NOT NULL DEFAULT 'after_lottery' AFTER display_order,
  ADD KEY idx_bot_menu_buttons_placement_order(is_active,placement,display_order,id);
