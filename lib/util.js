// small date helpers shared by the planner, chapters and store
const dOnly = d => { const x = new Date(d); return new Date(x.getFullYear(), x.getMonth(), x.getDate()); };
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const dayDiff = (a, b) => Math.round((dOnly(b) - dOnly(a)) / 864e5); // b - a, in whole days
const hm = m => { const h = Math.floor(m / 60), r = m % 60; return h === 0 ? `${r} د` : r === 0 ? `${h} س` : `${h} س ${r} د`; };
module.exports = { dOnly, addDays, dayDiff, hm };
