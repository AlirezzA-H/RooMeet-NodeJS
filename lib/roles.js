// Site-wide roles, lowest to highest. Stored in users.role (see db.js).
// A guest is not a role: it is a visitor without an account / not logged in.
const ROLES = ['member', 'supporter', 'admin', 'owner'];
const rank = (role) => ROLES.indexOf(role);
const atLeast = (role, min) => rank(role) !== -1 && rank(role) >= rank(min);

module.exports = { ROLES, rank, atLeast };
