# Campaign-targeted messaging and discount codes

## Scope

This feature adds a small campaign marketing workflow to the existing Telegram bot. It does not add an online shop, cart, inventory, accounting, payment gateway, POS integration, or CRM. Existing campaign registration, raffle-code issuance, manual payment review, draw verification, support, and general broadcast behavior remain unchanged.

## Message types and consent

Marketing consent is stored separately from the existing privacy-consent record.

- Every participant starts with campaign marketing messages disabled. The migration does not opt in existing participants.
- Participants can enable or disable marketing messages from the user menu.
- Campaign marketing broadcasts and discount-code issuance include only active participants who opted in.
- Consent is checked again immediately before a marketing broadcast is sent, before a discount code is issued, and immediately before its queued notification is delivered.
- Draw-result notices are service notifications, not marketing offers. A super-admin prepares the message for winners or non-winners after the draw is completed; the system creates a draft and sends it only after the admin explicitly confirms it. These notices do not depend on marketing opt-in.
- The existing general broadcast flow is intentionally unchanged in this release. Its current audience behavior is preserved.

## Campaign-targeted messages

An authorized super-admin selects a campaign, one of three audience segments, a source Telegram message, and immediate or scheduled delivery.

Supported segments:
- All eligible participants
- Winners (only after a completed draw)
- Non-winners (only after a completed draw)

Marketing messages require marketing opt-in. Draw-result notices are restricted to winners or non-winners and are prepared from the result screen after draw completion. In both cases, the administrator supplies the source message and receives a draft first. No message is sent before explicit confirmation through the existing broadcast confirmation action.

Scheduling is limited to the next 90 days. The admin enters Tehran-local date/time; UTC is stored. The existing queue, pause/resume/cancel controls, recipient snapshots, delivery accounting, and uncertain-delivery protections are reused.

## Discount offers

One discount offer can be created for a campaign after its draw is completed. Codes are issued only to active, eligible non-winners who have opted into marketing messages. Each eligible participant receives one unique code for that offer.

Each offer is restricted to exactly one product group:
- Phones
- Accessories

The offer uses exactly one discount method:
- Percentage discount
- Fixed amount discount

A code cannot combine both product groups or both discount methods. Rules are copied into each issued code and cannot be silently changed later. Each code is unique, belongs to one participant, and can be consumed only once.

All discount values and purchase amounts are in Iranian tomans. Percentage values are stored as basis points. The calculated discount is capped at the purchase amount, so the final payable amount cannot become negative.

## In-store redemption

This release provides a manual in-store workflow, not a POS integration. An authorized super-admin enters the code, selects the matching product group, records whether the customer is new or existing, and enters the purchase amount in tomans. The bot calculates the discount and sends the transaction details to the code owner in Telegram for confirmation.

- A code is reserved for at most 10 minutes, or until its own expiry if sooner.
- Customer confirmation consumes the code once.
- Customer rejection releases the code for another attempt while it remains valid and notifies the admin who started the redemption.
- Expired confirmation requests release the reservation and notify the admin; expired codes cannot be redeemed.
- A database row lock prevents concurrent redemptions of the same code.

The new/existing customer classification is selected manually by the seller and confirmed by the customer; it is not independently verified against a customer database. Reports therefore represent seller-entered classifications, not verified unique-customer counts.

## Reporting

The campaign marketing report aggregates approved campaign broadcasts, audience entries, successful/failed/uncertain deliveries, result notices, discount-code issuance, redemptions, confirmed sales, recorded purchase amounts, discounts, and final amounts.

These are operational records entered during manual redemption. They are not proof of actual cash collection or accounting reconciliation. Recipient totals are delivery entries across jobs, not deduplicated unique people.

## Data and deployment notes

Migration `20261207_001_campaign_marketing_discounts.sql` creates the new tables and adds one nullable marketing-consent reference column to the notification Outbox. Existing Outbox rows keep a NULL reference and retain their current delivery behavior. The migration does not update existing participants or campaign/payment/draw rows. New participants are not opted in by default. The migration is additive and has a fail-closed replay guard. Deployment still requires the normal migration approval and release procedure; this PR must not be merged or deployed automatically.
