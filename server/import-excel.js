/**
 * Import the full role × task X-mark matrix from Excel into data/role-matrix.js
 *
 * Usage:
 *   node import-excel.js [path-to-matrix.xlsx]
 *
 * Expected sheet layout (any sheet name):
 *   Row 0 or 1: header — task column + 13 role columns (French or English names OK)
 *   Following rows: task name | x/X (or blank) per role
 *
 * Marks are read as-is (no green-cell special casing). Any non-empty cell that
 * looks like a mark (x, X, 1, yes, oui) counts.
 */
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');

const DATA_DIR = path.join(__dirname, 'data');
const OUT_PATH = path.join(DATA_DIR, 'role-matrix.js');
const LAB_ESSAIS_OUT = path.join(DATA_DIR, 'lab-essais.js');

const CANONICAL_ROLES = [
  'Process Engineer',
  'Energy Engineer',
  'TL Industrial, Process and Energy',
  'Laboratory Technician',
  'Laboratory Engineer',
  'Laboratory Team Leader',
  'R&D ENGINEER',
  'R&D leader',
  'R&D TL',
  'Project Manager',
  'Technical Designer',
  'Costing Engineer',
  'IT Developer'
];

/** Map spreadsheet headers → canonical English role names used in the app. */
const ROLE_ALIASES = {
  'ingénieur process': 'Process Engineer',
  'ingenieur process': 'Process Engineer',
  'process engineer': 'Process Engineer',
  'ingénieur energie': 'Energy Engineer',
  'ingenieur energie': 'Energy Engineer',
  'ingénieur énergie': 'Energy Engineer',
  'energy engineer': 'Energy Engineer',
  'tl indus, process et énergie': 'TL Industrial, Process and Energy',
  'tl indus, process et energie': 'TL Industrial, Process and Energy',
  'tl industrial, process and energy': 'TL Industrial, Process and Energy',
  'tl indus, process and energy': 'TL Industrial, Process and Energy',
  'technicien laboratoire': 'Laboratory Technician',
  'laboratory technician': 'Laboratory Technician',
  'ingénieur laboratoire': 'Laboratory Engineer',
  'ingenieur laboratoire': 'Laboratory Engineer',
  'laboratory engineer': 'Laboratory Engineer',
  'laboratory team leader': 'Laboratory Team Leader',
  'r&d engineer': 'R&D ENGINEER',
  'r&d leader': 'R&D leader',
  'r&d tester': 'R&D leader',
  'r&d tl': 'R&D TL',
  'chef projet': 'Project Manager',
  'chef de projet': 'Project Manager',
  'project manager': 'Project Manager',
  'technical designer': 'Technical Designer',
  'costing engineer': 'Costing Engineer',
  'it developer': 'IT Developer',
  'ingénieur labo': 'Laboratory Engineer',
  'ingenieur labo': 'Laboratory Engineer',
  'technicien labo': 'Laboratory Technician'
};

function normalizeHeader(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function resolveRole(header) {
  const key = normalizeHeader(header);
  if (!key) return null;
  if (ROLE_ALIASES[key]) return ROLE_ALIASES[key];
  const exact = CANONICAL_ROLES.find(r => r.toLowerCase() === key);
  return exact || null;
}

function isMarked(val) {
  if (val == null || val === '') return false;
  if (typeof val === 'number') return val !== 0;
  const s = String(val).trim().toLowerCase();
  if (!s) return false;
  return ['x', '1', 'yes', 'y', 'oui', 'o', 'true'].includes(s);
}

function findHeaderRow(rows) {
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const row = rows[i] || [];
    let resolved = 0;
    for (let c = 1; c < row.length; c++) {
      if (resolveRole(row[c])) resolved++;
    }
    if (resolved >= 5) return i;
  }
  throw new Error('Could not find a header row with role names');
}

function parseMatrix(filePath) {
  const wb = XLSX.readFile(filePath);
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null, raw: false });
  const headerRowIndex = findHeaderRow(rows);
  const header = rows[headerRowIndex] || [];

  const roleColumns = [];
  for (let c = 1; c < header.length; c++) {
    const role = resolveRole(header[c]);
    if (role) roleColumns.push({ col: c, role });
  }

  if (roleColumns.length === 0) {
    throw new Error('No recognizable role columns in header');
  }

  const tasks = [];
  const marks = [];

  for (let r = headerRowIndex + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const taskRaw = row[0];
    if (taskRaw == null || String(taskRaw).trim() === '') continue;
    const task = String(taskRaw).trim();
    const lower = task.toLowerCase();
    if (lower.includes('tâches') || lower.includes('taches') || lower === 'task') continue;

    const hit = [];
    for (const { col, role } of roleColumns) {
      if (isMarked(row[col])) {
        const idx = CANONICAL_ROLES.indexOf(role);
        if (idx >= 0 && !hit.includes(idx)) hit.push(idx);
      }
    }
    hit.sort((a, b) => a - b);
    tasks.push(task);
    marks.push(hit.join(','));
  }

  if (tasks.length === 0) {
    throw new Error('No task rows found in matrix');
  }

  return {
    roles: CANONICAL_ROLES.slice(),
    tasks,
    marks,
    roleColumns: roleColumns.map(rc => rc.role),
    source: path.basename(filePath)
  };
}

function writeRoleMatrix({ roles, tasks, marks, source }) {
  const tasksByRole = Object.fromEntries(roles.map(role => [role, []]));
  tasks.forEach((task, rowIndex) => {
    const raw = marks[rowIndex];
    if (!raw) return;
    raw.split(',').map(Number).forEach(roleIndex => {
      const list = tasksByRole[roles[roleIndex]];
      if (list && !list.includes(task)) list.push(task);
    });
  });

  const body = `const roles = ${JSON.stringify(roles, null, 2)};

const tasks = ${JSON.stringify(tasks, null, 2)};

// Role indexes marked with X for each task row (imported from Excel).
const marks = [
${marks.map(m => `  '${m}'`).join(',\n')}
];

const tasksByRole = Object.fromEntries(roles.map(role => [role, []]));

tasks.forEach((task, rowIndex) => {
  const raw = marks[rowIndex];
  if (!raw) return;
  raw.split(',').map(Number).forEach(roleIndex => {
    const list = tasksByRole[roles[roleIndex]];
    if (list && !list.includes(task)) list.push(task);
  });
});

module.exports = {
  roles,
  tasksByRole,
  sources: [${JSON.stringify(source)}],
  importedAt: ${JSON.stringify(new Date().toISOString().slice(0, 10))}
};
`;

  fs.writeFileSync(OUT_PATH, body, 'utf8');
  return tasksByRole;
}

function parseLabEssaisSheet(filePath) {
  const wb = XLSX.readFile(filePath);
  const sheetName = wb.SheetNames.find(n => {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: null, raw: false });
    const header = (rows[0] || []).map(normalizeHeader);
    return header.includes('sous tache') || header.includes('sous tâche');
  });
  if (!sheetName) return null;

  const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], {
    header: 1,
    defval: null,
    raw: false
  });
  const header = rows[0] || [];
  const roleCols = [];
  for (let c = 2; c < header.length; c++) {
    const role = resolveRole(header[c]);
    if (role) roleCols.push({ col: c, role });
  }

  const parentTasks = new Set();
  const essais = [];
  const byRole = {};

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const parent = row[0] != null ? String(row[0]).trim() : '';
    const sous = row[1] != null ? String(row[1]).trim() : '';
    if (parent) parentTasks.add(parent);
    if (!sous) continue;
    if (!essais.includes(sous)) essais.push(sous);
    for (const { col, role } of roleCols) {
      if (!isMarked(row[col])) continue;
      if (!byRole[role]) byRole[role] = [];
      if (!byRole[role].includes(sous)) byRole[role].push(sous);
    }
  }

  // Lab TL is not on Feuil2 — give the full essay list (team lead sees all types).
  if (!byRole['Laboratory Team Leader']) {
    byRole['Laboratory Team Leader'] = essais.slice();
  }

  const labTasks = [...parentTasks];
  if (!labTasks.includes("Réalisation d'un essai laboratoire")) {
    labTasks.unshift("Réalisation d'un essai laboratoire");
  }
  // Keep legacy combined name for older saved entries
  if (!labTasks.includes('Réalisation/Suivi/participation à un essai laboratoire')) {
    labTasks.push('Réalisation/Suivi/participation à un essai laboratoire');
  }

  return { essais, byRole, labTasks, sheetName };
}

function writeLabEssais(parsed, source) {
  if (!parsed) {
    console.log('No lab-essai subtype sheet found (expected “sous tache” header) — left lab-essais.js unchanged');
    return;
  }

  const byRoleLiteral = Object.entries(parsed.byRole)
    .map(([role, list]) => `  ${JSON.stringify(role)}: ${JSON.stringify(list, null, 2).replace(/\n/g, '\n  ')}`)
    .join(',\n');

  const body = `// Generated by import-excel.js from ${JSON.stringify(source)} / ${JSON.stringify(parsed.sheetName)}
const LAB_ESSAI_TASKS = ${JSON.stringify(parsed.labTasks, null, 2)};

const LAB_ESSAI_TASK = LAB_ESSAI_TASKS[0];

const LAB_ESSAIS = ${JSON.stringify(parsed.essais, null, 2)};

const LAB_ESSAI_BY_ROLE = {
${byRoleLiteral}
};

function getLabEssaisForRole(poste) {
  if (!poste) return LAB_ESSAIS.slice();
  const exact = LAB_ESSAI_BY_ROLE[poste];
  if (exact) return exact.slice();
  const key = Object.keys(LAB_ESSAI_BY_ROLE).find(
    role => role.toLowerCase() === String(poste).toLowerCase()
  );
  return key ? LAB_ESSAI_BY_ROLE[key].slice() : LAB_ESSAIS.slice();
}

function isLabEssaiTask(tache) {
  const name = String(tache || '').trim();
  return LAB_ESSAI_TASKS.some(t => t === name);
}

module.exports = {
  LAB_ESSAI_TASK,
  LAB_ESSAI_TASKS,
  LAB_ESSAIS,
  LAB_ESSAI_BY_ROLE,
  getLabEssaisForRole,
  isLabEssaiTask
};
`;

  fs.writeFileSync(LAB_ESSAIS_OUT, body, 'utf8');
  console.log('Wrote', LAB_ESSAIS_OUT);
  console.log(
    Object.entries(parsed.byRole)
      .map(([role, list]) => `  essai ${role}: ${list.length}`)
      .join('\n')
  );
}

function resolveInputPath(argvPath) {
  if (argvPath) {
    const abs = path.isAbsolute(argvPath) ? argvPath : path.resolve(process.cwd(), argvPath);
    if (!fs.existsSync(abs)) throw new Error(`File not found: ${abs}`);
    return abs;
  }

  const preferred = [
    'role-task-matrix.xlsx',
    'matrice-roles-taches.xlsx',
    'matrice.xlsx',
    'Liste-actions-standards-R&D.xlsx'
  ];
  for (const name of preferred) {
    const p = path.join(DATA_DIR, name);
    if (fs.existsSync(p)) return p;
  }

  const candidates = fs
    .readdirSync(DATA_DIR)
    .filter(f => /\.xlsx$/i.test(f))
    .map(f => path.join(DATA_DIR, f));

  if (candidates.length === 1) return candidates[0];
  throw new Error(
    'Pass the matrix Excel path, or place it in server/data/ as role-task-matrix.xlsx\n' +
      'Example: node import-excel.js "C:\\path\\to\\matrix.xlsx"'
  );
}

function main() {
  const filePath = resolveInputPath(process.argv[2]);
  console.log('Reading', filePath);
  const parsed = parseMatrix(filePath);
  const tasksByRole = writeRoleMatrix(parsed);
  writeLabEssais(parseLabEssaisSheet(filePath), path.basename(filePath));

  console.log('Wrote', OUT_PATH);
  console.log(`tasks=${parsed.tasks.length} roles_detected=${parsed.roleColumns.length}`);
  console.log(
    Object.entries(tasksByRole)
      .map(([role, list]) => `  ${role}: ${list.length}`)
      .join('\n')
  );
}

main();
