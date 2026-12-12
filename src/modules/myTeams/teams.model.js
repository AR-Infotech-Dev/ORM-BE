import { query, DB_PREFIX } from "#config/database.js";
export const getTeamsCounts = async (userId, companyId) => {
  const [teams_count, active_members, direct_reports] = await Promise.all([
    query(
      `WITH RECURSIVE team AS ( SELECT user_id FROM ab_users WHERE user_id = ? AND company_id = ? UNION ALL SELECT u.user_id FROM ab_users u INNER JOIN team t ON u.reporting_to = t.user_id WHERE u.company_id = ? ) SELECT COUNT(*) - 1 AS team_count FROM team`,
      [userId, companyId, companyId]
    ),
    query(
      `WITH RECURSIVE team AS ( SELECT user_id, status FROM ab_users WHERE user_id = ? AND company_id = ? UNION ALL SELECT u.user_id, u.status FROM ab_users u INNER JOIN team t ON u.reporting_to = t.user_id WHERE u.company_id = ? ) SELECT COUNT(*) AS active_members FROM team WHERE status = 'active' AND user_id != ?`,
      [userId, companyId, companyId, userId]
    ),
    query(`SELECT COUNT(user_id) AS direct_reports FROM ab_users WHERE reporting_to = ? AND company_id = ? ;`, [
      userId,
      companyId
    ])
  ]);

  return {
    team_count: Number(teams_count?.[0]?.team_count || 0),
    active_members: Number(active_members?.[0]?.active_members || 0),
    pending_followups: Number(teams_count?.[0]?.team_count || 0),
    direct_reports: Number(direct_reports?.[0]?.direct_reports || 0)
  };
};
