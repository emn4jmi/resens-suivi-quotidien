const TEAM_DEFINITIONS = [
  {
    id: 'industrial',
    name: 'Équipe Industriel, Process et Énergie',
    adminRole: 'TL Industrial, Process and Energy',
    memberRoles: ['Process Engineer', 'Energy Engineer'],
    webhookEnv: 'TL_INDUSTRIAL_WEBHOOK_URL'
  },
  {
    id: 'laboratory',
    name: 'Équipe Laboratoire',
    adminRole: 'Laboratory Team Leader',
    memberRoles: ['Laboratory Technician', 'Laboratory Engineer'],
    webhookEnv: 'LAB_TEAM_LEADER_WEBHOOK_URL'
  },
  {
    id: 'rd',
    name: 'Équipe R&D',
    adminRole: 'R&D TL',
    memberRoles: [
      'R&D leader',
      'R&D ENGINEER',
      'Project Manager',
      'Technical Designer',
      'Costing Engineer',
      'IT Developer'
    ],
    webhookEnv: 'RD_TL_WEBHOOK_URL'
  }
];

const LEGACY_ROLE_ALIASES = {
  'Ingénieur Process': 'Process Engineer',
  'Ingenieur Process': 'Process Engineer',
  'Ingénieur Energie': 'Energy Engineer',
  'Ingénieur Énergie': 'Energy Engineer',
  'Ingenieur Energie': 'Energy Engineer',
  'Technicien Laboratoire': 'Laboratory Technician',
  'Ingénieur Laboratoire': 'Laboratory Engineer',
  'Ingenieur Laboratoire': 'Laboratory Engineer',
  'Chef de projet': 'Project Manager',
  'Chef Projet': 'Project Manager',
  'TL indus, process et énergie': 'TL Industrial, Process and Energy',
  'TL indus, process et energie': 'TL Industrial, Process and Energy'
};

function normalizeRole(role) {
  return LEGACY_ROLE_ALIASES[role] || role;
}

function getTeamByAdminRole(role) {
  const normalized = normalizeRole(role);
  return TEAM_DEFINITIONS.find(team => team.adminRole === normalized) || null;
}

function isTeamAdminRole(role) {
  return !!getTeamByAdminRole(role);
}

function getVisibleRoles(role) {
  const team = getTeamByAdminRole(role);
  return team ? [team.adminRole, ...team.memberRoles] : [role];
}

function canViewUser(caller, target) {
  if (!caller || !target) return false;
  if (caller.nom === target.nom) return true;
  const team = getTeamByAdminRole(caller.poste);
  return !!team && team.memberRoles.includes(normalizeRole(target.poste));
}

function canManageUser(caller, target) {
  if (!caller || !target) return false;
  const team = getTeamByAdminRole(caller.poste);
  return !!team && team.memberRoles.includes(normalizeRole(target.poste));
}

function publicTeamInfo(role) {
  const team = getTeamByAdminRole(role);
  if (!team) return null;
  return {
    id: team.id,
    name: team.name,
    adminRole: team.adminRole,
    memberRoles: [...team.memberRoles]
  };
}

module.exports = {
  TEAM_DEFINITIONS,
  LEGACY_ROLE_ALIASES,
  normalizeRole,
  getTeamByAdminRole,
  isTeamAdminRole,
  getVisibleRoles,
  canViewUser,
  canManageUser,
  publicTeamInfo
};
