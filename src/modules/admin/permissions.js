export const rolePermissions=Object.freeze({
  // Environment-configured system owners are represented by system_owner.
  // Database-backed general managers receive the same operational wildcard,
  // while role administration is protected by a separate owner-only guard.
  system_owner:Object.freeze(['*']),
  general_manager:Object.freeze(['*']),
  campaign_manager:Object.freeze(['dashboard.read','campaign.read','campaign.write','participant.read']),
  finance_manager:Object.freeze(['dashboard.read','payment.read','payment.review','payment.settings','payment.export','report.read']),
  support_agent:Object.freeze(['dashboard.read','support.read','support.reply','support.manage']),
  store_manager:Object.freeze(['store.manage'])
});
export const assignableRoles=Object.freeze(['store_manager','campaign_manager','finance_manager','support_agent','general_manager']);
export function roleHasPermission(role,permission){
  const allowed=rolePermissions[role]||[];
  return allowed.includes('*')||allowed.includes(permission);
}
