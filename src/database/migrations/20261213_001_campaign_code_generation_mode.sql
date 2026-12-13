ALTER TABLE campaigns
  ADD COLUMN code_generation_mode ENUM('random_sequential','sequential') NOT NULL DEFAULT 'random_sequential' AFTER codes_per_entry;

-- Append the new campaign-creation step without removing any existing admin workflow state.
ALTER TABLE admin_wizards
  MODIFY COLUMN step ENUM(
    'select_type','title','description','poster','prize_title','prize_description',
    'prize_value','starts_at','ends_at','draw_at','terms','capacity','code_generation_mode','codes',
    'price','payment_methods','confirm','payment_settings','payment_reject',
    'draw_publication_reference','draw_publication_confirm','campaign_edit_value'
  ) NOT NULL;
