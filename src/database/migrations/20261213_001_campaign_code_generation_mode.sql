ALTER TABLE campaigns
  ADD COLUMN code_generation_mode ENUM('random_sequential','sequential') NOT NULL DEFAULT 'random_sequential' AFTER codes_per_entry;
