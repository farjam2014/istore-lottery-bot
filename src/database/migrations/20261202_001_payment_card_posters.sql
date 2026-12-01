ALTER TABLE payment_bank_cards
  ADD COLUMN poster_file_id VARCHAR(1024) NULL AFTER instructions;

ALTER TABLE payment_orders
  ADD COLUMN card_poster_file_id VARCHAR(1024) NULL AFTER payment_instructions;
