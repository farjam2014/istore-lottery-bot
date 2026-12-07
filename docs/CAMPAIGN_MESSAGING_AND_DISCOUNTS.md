# Campaign-targeted messaging and discount codes

## Scope

This feature extends the existing Telegram campaign platform. It does not add an online shop, cart, inventory, accounting, payment gateway, or CRM. Existing campaign registration, code issuance, manual payment review, draw verification, support, and the existing general broadcast flow remain in place.

## Marketing consent

- Marketing consent is stored separately from the existing privacy-consent record.
- Every participant starts with marketing messages disabled. No existing participant is opted in by migration.
- Participants can enable or disable campaign marketing messages from the user menu.
- Campaign-targeted broadcasts and discount-code issuance include only active participants whose marketing preference is enabled.
- Consent is checked again immediately before a targeted broadcast recipient is sent a message and again before a discount code is issued.
- Existing general broadcast behavior is intentionally unchanged in this release; this new consent gate applies to the new campaign-targeted flows only.

## Campaign-targeted messages

An administrator selects a campaign, an audience segment, a source Telegram message, and immediate or scheduled delivery. Scheduling is limited to the next 90 days and uses Tehran-local input converted to UTC for storage.

Supported segments:
- All eligible campaign participants
- Winners or non-winners (only after a completed draw)
- Participants with active raffle codes
- Participants with approved payments or open payment requests (awaiting receipt, under review, or rejected and still within validity)
- Participants with a discount code or an unused discount code

The system creates a draft first. The existing broadcast confirmation action snapshots eligible recipients and then uses the existing queue, pause/resume/cancel controls, delivery accounting, and uncertain-delivery protections. Scheduled jobs are not delivered before their stored UTC time.

## Discount offers

One discount offer can be created for a campaign after its draw is completed. Codes are issued only to eligible non-winners who have active profiles and have opted into marketing messages. Each eligible participant receives one unique code for that offer.

Each offer can define one or more product groups:
- Phones
- Accessories
- Other goods

Each group supports:
- Percentage discount
- Fixed amount discount
- Combined percentage plus fixed amount

All discount values and purchase amounts are in Iranian tomans. Percentage values are stored as basis points. Combined discounts are additive and capped at the purchase amount, so the final payable amount cannot become negative. The exact rules are copied into each issued code and cannot be silently changed later.

## In-store redemption

This release provides a manual in-store workflow, not a POS integration. An authorized super-admin enters the code, product group, customer type, and purchase amount in tomans. The bot calculates the discount and sends the transaction details to the code owner in Telegram for confirmation.

- A code is reserved for at most 10 minutes, or until its own expiry if sooner.
- Customer confirmation consumes the code once.
- Customer rejection releases the code for another attempt while it remains valid.
- Expired confirmation requests release the reservation; expired codes cannot be redeemed.
- A database row lock prevents two concurrent redemptions of the same code.

The new/existing customer classification is selected manually by the seller and confirmed by the customer; it is not independently verified against a customer database. Reports therefore represent seller-entered classifications, not verified unique-customer counts.

## Reporting

Per campaign, the discount report includes codes issued, redeemed, unused, reserved, expired, confirmed sales, seller-classified new/existing customers, purchase amount, discount amount, and final amount recorded.

These are operational records entered during manual redemption. They are not proof of actual cash collection or accounting reconciliation.

## Data and deployment notes

Migration `20261207_001_campaign_marketing_discounts.sql` creates the new tables only. It does not update existing participants or campaign/payment/draw rows. The migration is additive and has a fail-closed replay guard. Deployment still requires the normal migration approval and release procedure; this PR must not be merged or deployed automatically.
