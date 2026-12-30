const TEAM_DEFINITIONS = [
  {
    id: 'industrial',
    name: 'Équipe Industriel, Process et Énergie',
    adminRole: 'TL Industrial, Process and Energy',
    memberRoles: ['Process Engineer', 'Energy Engineer', 'Technicien Engineering'],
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
      'IT Developer'
    ],
    webhookEnv: 'RD_TL_WEBHOOK_URL'
  },
  {
    id: 'project',
    name: 'Équipe Projet / Design / Costing',
    adminRole: 'Projects TL',
    memberRoles: ['Project Manager', 'Technical Designer', 'Costing Engineer'],
    webhookEnv: 'PROJECT_TEAM_WEBHOOK_URL'
  }
];

// Roles not assigned to any team TL — managed directly by super admin
// (Project Manager / Technical Designer / Costing Engineer now belong to the Projects TL team)
const SUPER_ADMIN_MANAGED_ROLES = [];

const SUPER_ADMIN_ROLE = 'Dir R&D et ENG';

// Maintains client/project reference data (IT tab, new project/client notifications)
const IT_DEVELOPER_ROLE = 'IT Developer';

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

function isSuperAdmin(role) {
  return normalizeRole(role) === SUPER_ADMIN_ROLE;
}

function isITDeveloper(role) {
  return normalizeRole(role) === IT_DEVELOPER_ROLE;
}

function isTeamAdminRole(role) {
  return !!getTeamByAdminRole(role) || isSuperAdmin(role);
}

function getVisibleRoles(role) {
  const team = getTeamByAdminRole(role);
  return team ? [team.adminRole, ...team.memberRoles] : [role];
}

function canViewUser(caller, target) {
  if (!caller || !target) return false;
  if (isSuperAdmin(caller.poste)) return true;
  if (caller.nom === target.nom) return true;
  const team = getTeamByAdminRole(caller.poste);
  return !!team && team.memberRoles.includes(normalizeRole(target.poste));
}

function canManageUser(caller, target) {
  if (!caller || !target) return false;
  if (isSuperAdmin(caller.poste)) return true;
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
  SUPER_ADMIN_ROLE,
  IT_DEVELOPER_ROLE,
  SUPER_ADMIN_MANAGED_ROLES,
  LEGACY_ROLE_ALIASES,
  normalizeRole,
  getTeamByAdminRole,
  isTeamAdminRole,
  isSuperAdmin,
  isITDeveloper,
  getVisibleRoles,
  canViewUser,
  canManageUser,
  publicTeamInfo
};
