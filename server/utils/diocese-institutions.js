// A diocese's institutions, year by year: for Diocese by Diocese's ladder,
// which is read for gaps in the data. Built once per process from every
// almanac record, like loadFacts.
//
// An institution is "associated" with a diocese if it was listed under it in
// any year (the printed diocese, via the timeline's names: dioceseIdAsListed),
// or if its id carries the diocese's prefix (a `roc.ny` parish the almanac
// only ever listed under Buffalo is still Rochester's by its id).
//
// For each: the years listed under this diocese, the years listed under
// another, and the years it is missing: not listed at all, though listed both
// before and after, in a year for which the diocese it was listed under on
// either side of the gap does have records (so the gap is the institution's,
// not a year nobody transcribed).

const db = require('../models');
const dioceses = require('./dioceses');

// a nameless entry, as the data marks it
const PLACEHOLDER = /^\s*(not recorded|\(name not recorded\)|\[?unnamed institution\]?|[—–-])\s*$/i;

let _index = null;

async function loadIndex() {
    if (_index) return _index;
    const rows = await db.sequelize.query(
        `SELECT instID, year, instName, instType, diocese, diocese_reg, cityReg, stateReg
           FROM almanacRecords WHERE instID IS NOT NULL AND year IS NOT NULL ORDER BY year`,
        { type: db.Sequelize.QueryTypes.SELECT });
    const insts = new Map();       // id -> {id, name, type, city, state, home, listed: Map(year -> Set(dioceseId))}
    const years = new Set();
    const recorded = new Map();    // dioceseId -> Set(years with a record listed under it)
    for (const r of rows) {
        const y = Number(r.year);
        years.add(y);
        const listed = dioceses.dioceseIdAsListed(r.instID, r.diocese, r.diocese_reg) || '';
        if (listed) (recorded.get(listed) ?? recorded.set(listed, new Set()).get(listed)).add(y);
        // a branching id ("a&b") is a record of each of its ids
        for (const id of String(r.instID).split(/[&=]/)) {
            if (!id) continue;
            let inst = insts.get(id);
            if (!inst) insts.set(id, inst = { id, name: '', type: '', city: '', state: '', home: dioceses.canonicalDioceseId(id) || '', listed: new Map() });
            // ascending years: the latest name (one the almanac gave, where it ever did) and place win
            if (r.instName && (!PLACEHOLDER.test(r.instName) || !inst.name)) inst.name = r.instName;
            if (r.instType) inst.type = r.instType;
            if (r.cityReg) { inst.city = r.cityReg; inst.state = r.stateReg || ''; }
            (inst.listed.get(y) ?? inst.listed.set(y, new Set()).get(y)).add(listed);
        }
    }
    _index = { insts, years: [...years].sort((a, b) => a - b), recorded };
    return _index;
}

const cache = new Map();

/** Everything the ladder draws for one diocese id, or null if nothing is associated with it. */
async function dioceseInstitutions(id) {
    if (cache.has(id)) return cache.get(id);
    const { insts, years, recorded } = await loadIndex();
    const meta = dioceses.meta(id);
    const name = d => dioceses.meta(d)?.displayName || d;
    const has = (d, y) => !!recorded.get(d)?.has(y);

    const out = [];
    const shown = new Set();
    for (const inst of insts.values()) {
        const listedYears = [...inst.listed.keys()].sort((a, b) => a - b);
        const on = listedYears.filter(y => inst.listed.get(y).has(id));
        if (!on.length && inst.home !== id) continue;
        listedYears.forEach(y => shown.add(y));
        // the years under other dioceses, by diocese
        const elsewhere = new Map();
        for (const y of listedYears) {
            if (inst.listed.get(y).has(id)) continue;
            for (const d of inst.listed.get(y)) {
                if (d) (elsewhere.get(d) ?? elsewhere.set(d, []).get(d)).push(y);
            }
        }
        // missing: between its first and last listing, where a diocese it was
        // listed under on either side of the gap has records that year
        const missing = [];
        for (let i = 0; i + 1 < listedYears.length; i++) {
            const before = listedYears[i], after = listedYears[i + 1];
            const sides = [...inst.listed.get(before), ...inst.listed.get(after)].filter(Boolean);
            for (const y of years) {
                if (y > before && y < after && sides.some(d => has(d, y))) missing.push(y);
            }
        }
        out.push({
            id: inst.id, name: inst.name, type: inst.type,
            place: [inst.city, inst.state].filter(Boolean).join(', '),
            years: on,
            other: [...elsewhere].map(([d, ys]) => ({ id: d, name: name(d), years: ys })),
            missing,
        });
    }
    if (!out.length) { cache.set(id, null); return null; }
    out.sort((a, b) => (a.years[0] ?? Infinity) - (b.years[0] ?? Infinity) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

    // the columns: every year one of these institutions is listed, and every
    // year in the data when the see existed (so a year with nothing shows)
    for (const y of years) if (meta?.existsYears.has(y)) shown.add(y);
    const columns = years.filter(y => shown.has(y));
    const result = {
        diocese: { id, name: name(id), known: !!meta },
        years: columns,
        // the see existed, and the data has that year, but nothing is listed under it
        unrecorded: meta ? columns.filter(y => meta.existsYears.has(y) && !has(id, y)) : [],
        institutions: out,
        totals: {
            institutions: out.length,
            withMissing: out.filter(i => i.missing.length).length,
            missingYears: out.reduce((n, i) => n + i.missing.length, 0),
        },
    };
    cache.set(id, result);
    return result;
}

module.exports = { dioceseInstitutions };
