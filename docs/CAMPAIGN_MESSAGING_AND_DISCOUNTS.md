# Campaign-targeted messaging and discount codes

## Scope

This feature adds campaign-targeted messaging and discount workflows to the existing Telegram bot. It does not add an online shop, cart, inventory, accounting, payment gateway, POS integration, or CRM. Existing campaign registration, raffle-code issuance, manual payment review, draw verification, support, and general broadcast behavior remain unchanged.

## Message types and audiences

Campaign promotional messages and campaign result notices can be prepared by administrators with the `campaign.write` permission (including campaign managers). Participants do not have a bot setting to enable or disable promotional messages. Generic all-user broadcasts and discount redemption remain super-admin-only.

Supported campaign audiences:
- All eligible participants in the selected campaign
- Winners (only after a completed draw)
- Non-winners (only after a completed draw)

An administrator with `campaign.write` selects a campaign, audience, source Telegram message, and immediate or scheduled delivery. The administrator receives a draft and explicitly confirms it before any message is sent. Scheduling is limited to the next 90 days. The admin enters Tehran-local date/time; UTC is stored.

The existing broadcast queue, pause/resume/cancel controls, recipient snapshots, delivery accounting, and uncertain-delivery protections are reused. Only active participants in the selected audience are included. Telegram can still reject delivery to users who blocked the bot, deactivated their account, or are otherwise unreachable; those outcomes are recorded rather than bypassed.

Draw-result notices are restricted to winners or non-winners and are prepared after draw completion. They use the same explicit draft and confirmation workflow.

## Discount offers

One discount offer can be created for a campaign after its draw is completed. Codes are issued to all active, eligible non-winners in that campaign; there is no participant-side marketing preference gate. Each eligible participant receives one unique code for that offer.

Each offer is restricted to exactly one product group:
- Phones
- Accessories

The offer uses exactly one discount method:
- Percentage discount
- Fixed amount discount

A code cannot combine both product groups or both discount methods. Rules are copied into each issued code and cannot be silently changed later. Each code is unique, belongs to one participant, and can be consumed only once.

All discount values and purchase amounts are in Iranian tomans. Percentage values are stored as basis points. The calculated discount is capped at the purchase amount, so the final payable amount cannot become negative.

## In-store redemption

This release provides a manual in-store workflow, not a POS integration. An authorized super-admin enters the discount code, selects the matching product group, records whether the customer is new or existing, and enters the purchase amount in tomans. The bot calculates the discount and sends the transaction details to the code owner in Telegram for confirmation.

- A code is reserved for at most 10 minutes, or until its own expiry if sooner.
- Customer confirmation consumes the code once.
- Customer rejection releases the code for another attempt while it remains valid and notifies the admin who started the redemption.
- Expired confirmation requests release the reservation and notify the admin; expired codes cannot be redeemed.
- A database row lock prevents concurrent redemptions of the same code.

The new/existing customer classification is selected manually by the seller and confirmed by the customer; it is not independently verified against a customer database. Reports therefore represent seller-entered classifications, not verified unique-customer counts.

## Reporting

The campaign report aggregates approved campaign broadcasts, audience entries, successful/failed/uncertain deliveries, result notices, discount-code issuance, redemptions, confirmed sales, recorded purchase amounts, discounts, and final amounts.

These are operational records entered during manual redemption. They are not proof of actual cash collection or accounting reconciliation. Recipient totals are delivery entries across jobs, not deduplicated unique people.

## Data and deployment notes

Migration `20261207_001_campaign_marketing_discounts.sql` creates the campaign-messaging and discount tables. The participant-facing promotional-message preference is not part of the user experience or delivery decision. Deployment still requires the normal migration approval and release procedure; this PR must not be merged or deployed automatically.

Promotional messaging must still follow the laws and platform rules applicable to the business and its recipients. Removing the in-bot preference control does not override those requirements.
