ALTER TABLE bot_menu_button_admin_sessions
  MODIFY COLUMN step ENUM(
    'create_title',
    'create_response',
    'create_placement',
    'edit_title',
    'edit_response'
  ) NOT NULL;
