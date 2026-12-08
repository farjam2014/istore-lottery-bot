-- Keep the existing legacy consent metadata untouched. The product has no participant-facing consent flow,
-- but removing that flow does not authorize deleting historical records from participants.
SELECT 1;
