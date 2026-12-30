const path = require('path');

const DATA_PATH = path.join(__dirname, 'data', 'role-matrix.js');
const LAB_ESSAIS_PATH = path.join(__dirname, 'data', 'lab-essais.js');

let cache = null;
let labCache = null;

function loadRolesData() {
  if (cache) return cache;
  delete require.cache[require.resolve(DATA_PATH)];
  cache = require(DATA_PATH);
  return cache;
}

function loadLabEssais() {
  if (labCache) return labCache;
  delete require.cache[require.resolve(LAB_ESSAIS_PATH)];
  labCache = require(LAB_ESSAIS_PATH);
  return labCache;
}

function reloadRolesData() {
  cache = null;
  labCache = null;
  loadLabEssais();
  return loadRolesData();
}

function getRoles() {
  return loadRolesData().roles || [];
}

function getTasksForRole(poste) {
  const data = loadRolesData();
  const map = data.tasksByRole || {};
  if (!poste) return [];

  if (map[poste]) return map[poste].slice();

  const aliases = {
    'technicien laboratoire': 'Laboratory Technician',
    'ingénieur laboratoire': 'Laboratory Engineer',
    'ingenieur laboratoire': 'Laboratory Engineer',
    'chef de projet': 'Project Manager',
    'chef projet': 'Project Manager',
    'ingénieur process': 'Process Engineer',
    'ingenieur process': 'Process Engineer',
    'ingénieur energie': 'Energy Engineer',
    'ingenieur energie': 'Energy Engineer',
    'tl indus, process et énergie': 'TL Industrial, Process and Energy',
    'tl indus, process et energie': 'TL Industrial, Process and Energy',
    'technicien engineering': 'Technicien Engineering',
    'technicien eng': 'Technicien Engineering'
  };
  const alias = aliases[String(poste).trim().toLowerCase()];
  if (alias && map[alias]) return map[alias].slice();

  const key = Object.keys(map).find(k => k.toLowerCase() === String(poste).toLowerCase());
  return key ? map[key].slice() : [];
}

function getAllTasksByRole() {
  return loadRolesData().tasksByRole || {};
}

function getLabEssaisForRole(poste) {
  return loadLabEssais().getLabEssaisForRole(poste);
}

function isLabEssaiTask(tache) {
  return loadLabEssais().isLabEssaiTask(tache);
}

module.exports = {
  loadRolesData,
  reloadRolesData,
  getRoles,
  getTasksForRole,
  getAllTasksByRole,
  getLabEssaisForRole,
  isLabEssaiTask,
  get LAB_ESSAI_TASK() {
    return loadLabEssais().LAB_ESSAI_TASK;
  },
  get LAB_ESSAI_TASKS() {
    return loadLabEssais().LAB_ESSAI_TASKS;
  },
  get LAB_ESSAIS() {
    return loadLabEssais().LAB_ESSAIS;
  },
  DATA_PATH
};
