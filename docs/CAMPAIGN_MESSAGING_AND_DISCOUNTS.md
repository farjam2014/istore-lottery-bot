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

Product groups are a configurable catalog, not a hard-coded two-value enum. Super-admins can create any number of groups with administrator-defined names, rename them, and deactivate them. The two initial groups are **Phones** and **Accessories**. Deactivating a group removes it from new offers, but codes already issued retain their own rules and group-name snapshots and can still select/use that group until expiry. Renaming or deactivating a catalog entry never rewrites historical offers, issued codes, or completed sales.

An offer can include any number of active product groups. The administrator selects the groups included in that campaign offer and configures an independent discount rule for each group. Each group rule uses exactly one method:
- Percentage discount
- Fixed amount discount

The rules, group IDs, and group-name snapshots are copied into the offer and each issued code. Changing a catalog name or deactivating a group does not silently alter an existing offer or issued code. A participant can select exactly one of the groups included in their code. They may change the selection while the code is still unused and no in-store redemption has started. The selection is locked when the seller starts redemption.

The offer is campaign-scoped and each participant receives at most one code for that campaign. That code can be successfully consumed only once. A participant may receive and use a separate campaign discount in another campaign. Rejected or expired confirmation attempts release the same code while valid; they do not create another code or permit a second successful use.

All discount values and purchase amounts are in Iranian rials. Percentage values are stored as basis points. The calculated discount is capped at the purchase amount, so the final payable amount cannot become negative.

### Participant-facing "My Discounts" area

The main user menu contains a separate **"تخفیف‌های من"** button; the existing **"کدهای من"** raffle-code flow is unchanged. The discount list is paginated and each code has a separate details view.

The list shows the campaign, unique code, current status, selected product group, each eligible group's configured discount rule, issue date, and expiry date. Details also show the full group/rule choices, selected group, issue/expiry dates, and the five most recent redemption attempts. For each displayed attempt, the participant can see its status, date, product group, purchase amount, discount amount, and final amount. The UI only displays minimum-purchase or maximum-discount conditions if those rules are actually configured by the discount engine; this release does not define such conditions.

The participant can choose or change a product group only while the code remains issued, unexpired, and no redemption is in progress. Once the seller starts redemption, the code is reserved and the group choice is locked. The bot reads the code and redemption data from the existing discount records; it does not create a second copy of the discount state.

## In-store redemption

This release provides a manual in-store workflow, not a POS integration. The customer first selects one eligible product group through the Telegram bot. An authorized super-admin enters the discount code and explicitly confirms that the actual purchased item belongs to the customer's selected group, then records whether the customer is new or existing and enters the purchase amount in rials. The bot has no POS or product-catalog integration; matching the purchased item to the configured group remains a seller responsibility. The service rechecks the selected group under a database row lock before starting the redemption, so a changed or stale selection cannot be applied accidentally. The bot calculates the discount and sends the transaction details to the code owner in Telegram for confirmation.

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

Migration `20261207_001_campaign_marketing_discounts.sql` creates the campaign-messaging and initial discount tables. Migration `20261209_001_configurable_discount_product_groups.sql` adds the configurable product-group catalog, migrates the initial phone/accessories rules and historical redemption labels, and stores the customer's selected group. Migration `20261210_001_discount_amounts_use_rials.sql` renames the four discount-redemption amount columns from `*_toman` to `*_rial` without changing their numeric values; application code, report queries, CSV headings, and service contracts use rial terminology consistently. The original `20261207` migration retains its historical column names because applied migration files are immutable. The participant-facing promotional-message preference is not part of the user experience or delivery decision. Deployment still requires the normal migration approval and release procedure; this PR must not be merged or deployed automatically.

Promotional messaging must still follow the laws and platform rules applicable to the business and its recipients. Removing the in-bot preference control does not override those requirements.
