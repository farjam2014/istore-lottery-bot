ALTER TABLE campaign_discount_redemptions
  RENAME COLUMN purchase_amount_toman TO purchase_amount_rial,
  RENAME COLUMN fixed_discount_toman TO fixed_discount_rial,
  RENAME COLUMN discount_amount_toman TO discount_amount_rial,
  RENAME COLUMN final_amount_toman TO final_amount_rial;
