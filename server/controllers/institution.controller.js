// Returns a network graph of all institutions, with optional filters. `tie`
// says what links two institutions: 'together' (default) = the same person
// listed at both in the same year (circuits, double duty); 'moved' = people
// who left one for the other (utils/careers.js), directed, in the year window
// by the year they arrived.
exports.getAllInstitutionNetwork = async (req, res) => {
    const { diocese, state, city, instType, instFunction, language, order } = req.query;
    // what links two institutions: people listed at both in one year, clergy who
    // left one for the other, or a station attended from another church
    const tie = ['moved', 'circuit'].includes(req.query.tie) ? req.query.tie : 'together';
    const params = parseNetworkParams(req.query);
    if (params.error) {
        return res.status(400).json({ message: params.error });
    }
    const { startYear, endYear, limit } = params;

    const key = cacheKey('institution/network', req.query);
    const cached = networkCache.get(key);
    if (cached) return res.send(cached);

    // Build WHERE clauses for almanacRecord (not institution)
    // These filters must be applied to ar1 and ar2
    const arWhere = [];
    const replacements = {};
    if (diocese) {
        arWhere.push('ar1.diocese_reg LIKE :diocese');
        replacements.diocese = `%${diocese}%`;
    }
    if (state) {
        arWhere.push('ar1.stateOrig LIKE :state');
        replacements.state = `%${state}%`;
    }
    if (city) {
        arWhere.push('ar1.cityOrig LIKE :city');
        replacements.city = `%${city}%`;
    }
    if (instType) {
        arWhere.push('ar1.instType LIKE :instType');
        replacements.instType = `%${instType}%`;
    }
    if (instFunction) {
        arWhere.push('ar1.instFunction LIKE :instFunction');
        replacements.instFunction = `%${instFunction}%`;
    }
    if (language) {
        arWhere.push('ar1.language LIKE :language');
        replacements.language = `%${language}%`;
    }
    if (order) {
        // Restrict to records of institutions run by the given religious order
        arWhere.push('ar1.ID IN (SELECT oiar.almanacRecordID FROM orderInAlmanacRecords oiar WHERE oiar.`order` LIKE :order)');
        replacements.order = `%${order}%`;
    }
    // Year filter
    if (startYear != null && endYear != null) {
        arWhere.push('ar1.year BETWEEN :startYear AND :endYear');
        replacements.startYear = startYear;
        replacements.endYear = endYear;
    } else if (startYear != null) {
        arWhere.push('ar1.year >= :startYear');
        replacements.startYear = startYear;
    } else if (endYear != null) {
        arWhere.push('ar1.year <= :endYear');
        replacements.endYear = endYear;
    }
    // Compose WHERE clause
    const arWhereClause = arWhere.length ? 'WHERE ' + arWhere.join(' AND ') : '';
    try {
        // Get all institution IDs matching filters (from almanacRecord)
        const insts = await db.sequelize.query(
            `SELECT DISTINCT ar1.instID FROM almanacRecords ar1 ${arWhereClause}`,
            { replacements, type: db.Sequelize.QueryTypes.SELECT }
        );
        const instIDs = insts.map(i => i.instID);
        if (instIDs.length === 0) return res.send({ nodes: [], edges: [] });

        // Find all pairs of institutions that share at least one person in common in the time window
        // Only include institutions in instIDs
        // Apply the same filters to ar1 in the join
        const edgeWhere = [];
        if (instIDs.length) {
            edgeWhere.push('ar1.instID IN (:instIDs)');
            edgeWhere.push('ar2.instID IN (:instIDs)');
        }
        if (arWhere.length) {
            // Only apply filters to ar1 (not ar2)
            edgeWhere.push(...arWhere);
        }
        const edgeWhereClause = edgeWhere.length ? 'WHERE ' + edgeWhere.join(' AND ') : '';
        const edges = tie === 'moved' ? await movedEdges(new Set(instIDs), startYear, endYear)
            : tie === 'circuit' ? await circuitEdges(new Set(instIDs), startYear, endYear)
            : await db.sequelize.query(
            `SELECT
                ar1.instID AS instID1,
                ar2.instID AS instID2,
                MIN(ar1.year) AS firstYear,
                COUNT(DISTINCT piar1.persID) AS weight
             FROM personInAlmanacRecords piar1
             JOIN almanacRecords ar1 ON piar1.almanacRecordID = ar1.ID
             JOIN personInAlmanacRecords piar2 ON piar2.persID = piar1.persID
             JOIN almanacRecords ar2 ON piar2.almanacRecordID = ar2.ID AND ar2.year = ar1.year
             ${edgeWhereClause}
               AND ar1.instID < ar2.instID
             GROUP BY ar1.instID, ar2.instID
             HAVING weight > 0`,
            { replacements: { ...replacements, instIDs }, type: db.Sequelize.QueryTypes.SELECT }
        );

        // Collect all institution IDs that appear in at least one edge
        const connectedIDs = new Set();
        for (const row of edges) {
            connectedIDs.add(row.instID1);
            connectedIDs.add(row.instID2);
        }
        if (connectedIDs.size === 0) return res.send({ nodes: [], edges: [] });

        // Get names and dioceses for all connected institutions (most recent name
        // in time window) — one batched query instead of one per institution
        const metaMap = {};
        const metaRows = await db.sequelize.query(
            `SELECT ar1.instID, ar1.instName, ar1.year, ar1.diocese_reg, ar1.latitude, ar1.longitude
             FROM almanacRecords ar1
             WHERE ar1.instID IN (:connectedIDs)
               ${endYear != null ? 'AND ar1.year <= :endYear' : ''}`,
            {
                replacements: { connectedIDs: Array.from(connectedIDs), endYear },
                type: db.Sequelize.QueryTypes.SELECT
            }
        );
        for (const rec of metaRows) {
            if (!metaMap[rec.instID] || rec.year > metaMap[rec.instID].year) {
                metaMap[rec.instID] = { instName: rec.instName, diocese: rec.diocese_reg, year: rec.year, lat: rec.latitude, lng: rec.longitude };
            }
        }
        for (const instID of connectedIDs) {
            if (!metaMap[instID]) {
                metaMap[instID] = { instName: instID, diocese: null };
            }
        }

        const edgeList = edges.map(row => ({
            from: row.instID1,
            to: row.instID2,
            weight: Number(row.weight),
            value: Number(row.weight),
            label: String(row.weight),
            // the first year the tie is listed, for growing the network year by year
            firstYear: row.firstYear != null ? Number(row.firstYear) : null,
            // curved, so moves both ways between two institutions draw as two lines
            ...(tie === 'moved' ? { arrows: 'to', tie, smooth: { enabled: true, type: 'curvedCW', roundness: 0.15 } } : {}),
            // a circuit runs from the church that attends to the station attended
            ...(tie === 'circuit' ? { arrows: 'to', tie } : {})
        }));
        // an institution joins the network with its first tie
        const joined = new Map();
        for (const e of edgeList) {
            if (e.firstYear == null) continue;
            for (const id of [e.from, e.to]) if (!joined.has(id) || e.firstYear < joined.get(id)) joined.set(id, e.firstYear);
        }

        // Weighted PageRank (using shared-person counts as edge weights)
        const nodeIDs = Array.from(connectedIDs);
        const pr = computePageRank(nodeIDs, edgeList);

        // Build nodes and edges, include diocese as group and pageRank for sizing
        const { institutionAttributes, INSTITUTION_ATTRIBUTES } = require('../utils/node-attributes');
        const attrs = await institutionAttributes();
        const allNodes = nodeIDs.map(id => ({
            id,
            // what the site knows of it (kind, congregation, ring), for "Colour by"
            attrs: attrs.get(id) || {},
            label: metaMap[id].instName,
            group: metaMap[id].diocese || 'Unknown',
            diocese: metaMap[id].diocese || 'Unknown',
            routeSegment: 'institutions',
            pageRank: pr[id],
            value: pr[id],
            firstYear: joined.get(id) ?? null,
            // where it stood (latest year in the window), for the map layout
            lat: metaMap[id].lat ?? null,
            lng: metaMap[id].lng ?? null
        }));

        // Cap the response at the most central nodes so huge unfiltered
        // queries stay renderable; truncated/totalNodes let the UI say so
        const result = shapeNetwork(allNodes, edgeList, req.query, limit);
        result.attributes = INSTITUTION_ATTRIBUTES;
        networkCache.set(key, result);
        res.send(result);
    } catch (error) {
        return res.status(500).json({ message: error.message });
    }
};
// Returns a bipartite network: institutions AND people as nodes, with an edge
// wherever a person appears in an institution's almanac records. Edge weight is
// the number of distinct years of that affiliation.
exports.getBipartiteNetwork = async (req, res) => {
    const { diocese, state, city, instType, instFunction, language, order, role, title } = req.query;
    const params = parseNetworkParams(req.query);
    if (params.error) {
        return res.status(400).json({ message: params.error });
    }
    const { startYear, endYear, limit } = params;

    const key = cacheKey('network/bipartite', req.query);
    const cached = networkCache.get(key);
    if (cached) return res.send(cached);

    const arWhere = [];
    const replacements = {};
    if (diocese) {
        arWhere.push('ar1.diocese_reg LIKE :diocese');
        replacements.diocese = `%${diocese}%`;
    }
    if (state) {
        arWhere.push('ar1.stateOrig LIKE :state');
        replacements.state = `%${state}%`;
    }
    if (city) {
        arWhere.push('ar1.cityOrig LIKE :city');
        replacements.city = `%${city}%`;
    }
    if (instType) {
        arWhere.push('ar1.instType LIKE :instType');
        replacements.instType = `%${instType}%`;
    }
    if (instFunction) {
        arWhere.push('ar1.instFunction LIKE :instFunction');
        replacements.instFunction = `%${instFunction}%`;
    }
    if (language) {
        arWhere.push('ar1.language LIKE :language');
        replacements.language = `%${language}%`;
    }
    if (role) {
        arWhere.push('piar1.role LIKE :role');
        replacements.role = `%${role}%`;
    }
    if (title) {
        arWhere.push('piar1.title LIKE :title');
        replacements.title = `%${title}%`;
    }
    if (order) {
        arWhere.push('ar1.ID IN (SELECT oiar.almanacRecordID FROM orderInAlmanacRecords oiar WHERE oiar.`order` LIKE :order)');
        replacements.order = `%${order}%`;
    }
    if (startYear != null && endYear != null) {
        arWhere.push('ar1.year BETWEEN :startYear AND :endYear');
        replacements.startYear = startYear;
        replacements.endYear = endYear;
    } else if (startYear != null) {
        arWhere.push('ar1.year >= :startYear');
        replacements.startYear = startYear;
    } else if (endYear != null) {
        arWhere.push('ar1.year <= :endYear');
        replacements.endYear = endYear;
    }
    const arWhereClause = arWhere.length ? 'WHERE ' + arWhere.join(' AND ') : '';

    try {
        // Every person-institution affiliation matching the filters
        const affiliations = await db.sequelize.query(
            `SELECT piar1.persID, ar1.instID, COUNT(DISTINCT ar1.year) AS weight
             FROM personInAlmanacRecords piar1
             JOIN almanacRecords ar1 ON piar1.almanacRecordID = ar1.ID
             ${arWhereClause}
             GROUP BY piar1.persID, ar1.instID`,
            { replacements, type: db.Sequelize.QueryTypes.SELECT }
        );
        if (affiliations.length === 0) return res.send({ nodes: [], edges: [], truncated: false, totalNodes: 0 });

        const persIDs = Array.from(new Set(affiliations.map(a => a.persID)));
        const instIDs = Array.from(new Set(affiliations.map(a => a.instID)));

        // Latest names within the filtered records, one batched query per side
        const persMeta = {};
        const persRows = await db.sequelize.query(
            `SELECT piar1.persID, piar1.name, ar1.year
             FROM personInAlmanacRecords piar1
             JOIN almanacRecords ar1 ON piar1.almanacRecordID = ar1.ID
             WHERE piar1.persID IN (:persIDs) ${arWhere.length ? 'AND ' + arWhere.join(' AND ') : ''}`,
            { replacements: { ...replacements, persIDs }, type: db.Sequelize.QueryTypes.SELECT }
        );
        for (const rec of persRows) {
            if (!persMeta[rec.persID] || rec.year > persMeta[rec.persID].year) {
                persMeta[rec.persID] = { name: rec.name || rec.persID, year: rec.year };
            }
        }

        const instMeta = {};
        const instRows = await db.sequelize.query(
            `SELECT ar1.instID, ar1.instName, ar1.year, ar1.diocese_reg
             FROM almanacRecords ar1
             WHERE ar1.instID IN (:instIDs)
               ${endYear != null ? 'AND ar1.year <= :endYear' : ''}`,
            { replacements: { instIDs, endYear }, type: db.Sequelize.QueryTypes.SELECT }
        );
        for (const rec of instRows) {
            if (!instMeta[rec.instID] || rec.year > instMeta[rec.instID].year) {
                instMeta[rec.instID] = { name: rec.instName || rec.instID, diocese: rec.diocese_reg, year: rec.year };
            }
        }

        const edgeList = affiliations.map(a => ({
            from: a.persID,
            to: a.instID,
            weight: Number(a.weight),
            value: Number(a.weight),
            label: String(a.weight)
        }));

        const nodeIDs = [...persIDs, ...instIDs];
        const pr = computePageRank(nodeIDs, edgeList);

        const allNodes = [
            ...persIDs.map(id => ({
                id,
                label: persMeta[id]?.name ?? id,
                group: 'people',
                routeSegment: 'people',
                pageRank: pr[id],
                value: pr[id]
            })),
            ...instIDs.map(id => ({
                id,
                label: instMeta[id]?.name ?? id,
                group: 'institutions',
                diocese: instMeta[id]?.diocese || 'Unknown',
                routeSegment: 'institutions',
                pageRank: pr[id],
                value: pr[id]
            }))
        ];

        const result = shapeNetwork(allNodes, edgeList, req.query, limit);
        networkCache.set(key, result);
        res.send(result);
    } catch (error) {
        return res.status(500).json({ message: error.message });
    }
};

const db = require("../models");
const { Sequelize } = db.sequelize;
const getPagination = require("../utils/get-pagination");
const { orderCondition } = require("../utils/religious-orders");
const { parseNetworkParams, parseIntParam, computePageRank, truncateToTopNodes, shapeNetwork, networkCache, cacheKey } = require("../utils/network");
const { loadMoves } = require("../utils/careers");
const dioceses = require("../utils/dioceses");

/** Edges of the 'moved' tie: [{instID1: from, instID2: to, weight: people}] among `inSet`. */
async function movedEdges(inSet, startYear, endYear) {
    const pairs = new Map();
    for (const m of await loadMoves()) {
        if ((startYear != null && m.y2 < startYear) || (endYear != null && m.y2 > endYear)) continue;
        if (m.from.inst === m.to.inst || !inSet.has(m.from.inst) || !inSet.has(m.to.inst)) continue;
        const k = `${m.from.inst}|${m.to.inst}`;
        let p = pairs.get(k);
        if (!p) pairs.set(k, p = { instID1: m.from.inst, instID2: m.to.inst, people: new Set(), firstYear: m.y2 });
        p.people.add(m.pers);
        if (m.y2 < p.firstYear) p.firstYear = m.y2;
    }
    return [...pairs.values()].map(p => ({ instID1: p.instID1, instID2: p.instID2, weight: p.people.size, firstYear: p.firstYear }));
}

/* Mission circuits as ties: from the church that attends (instID1) to the
   station it attends (instID2), weight = the years listed, among `inSet`. */
async function circuitEdges(inSet, startYear, endYear) {
    const rows = await db.sequelize.query(
        `SELECT h.instID AS instID1, d.instID AS instID2, COUNT(DISTINCT d.year) AS weight, MIN(d.year) AS firstYear
           FROM attendingInstitutions t
           JOIN almanacRecords d ON d.ID = t.attendedInstRecordID
           JOIN almanacRecords h ON h.ID = t.attendingInstRecordID
          WHERE d.instID <> h.instID
            ${startYear != null ? 'AND d.year >= :startYear' : ''}
            ${endYear != null ? 'AND d.year <= :endYear' : ''}
          GROUP BY h.instID, d.instID`,
        { replacements: { startYear, endYear }, type: db.Sequelize.QueryTypes.SELECT });
    return rows.filter(r => inSet.has(r.instID1) && inSet.has(r.instID2));
}
const Op = db.Sequelize.Op;
const { where } = require("sequelize");

const almanacRecord = db.almanacRecord;
const person = db.person;
const personInAlmanacRecord = db.personInAlmanacRecord;
const institution = db.institution;
const relatedInstitutions = db.relatedInstitutions;
const order = db.order;
const orderInAlmanacRecord = db.orderInAlmanacRecord;

/*exports.create = (req, res) => {
    const churches = req.body;

    const processedChurches = churches.map(institution => {
        const uniqueInstID = `${institution.year}-${institution.instID}`;
        const uniqueAttendingInstID = institution.uniqueAttendingInstID ? `${institution.year}-${institution.attendingInstID}` : null;
        return {
            ...institution,
            uniqueInstID: uniqueInstID,
            uniqueAttendingInstID: uniqueAttendingInstID
        }});

    almanacRecord.bulkCreate(processedChurches)
    .then(data => {
        res.send(data);
    })
    .catch(err => {
        res.status(500).send({
            message: err.message || "An error occurred while creating the almanacRecord."
        });
    });
};*/

// Browse-list index: one summary per institution (its latest-year name, type,
// diocese and place, plus every year it appears) and the list pre-sorted each
// way the browse page offers. Sorting by a correlated subquery per institution
// cost ~7s per page, so this is built once per process (like loadFacts() in
// stats.controller — restart the backend after a reseed).
let browseIndexPromise = null;
function loadBrowseIndex() {
    if (!browseIndexPromise) {
        browseIndexPromise = db.sequelize.query(
            `SELECT i.ID AS instID, ar.instName, ar.instType, ar.diocese, ar.cityReg, ar.stateReg, ar.year
               FROM institutions i
               LEFT JOIN almanacRecords ar ON ar.instID = i.ID
              ORDER BY i.ID, ar.year DESC`,
            { type: db.Sequelize.QueryTypes.SELECT }
        ).then(rows => {
            const byId = new Map();
            const allYears = new Set();
            for (const r of rows) {
                let s = byId.get(r.instID);
                if (!s) {
                    // rows arrive latest year first, so the first row is the latest record
                    s = {
                        ID: r.instID,
                        name: r.instName || '',
                        type: r.instType || '',
                        diocese: r.diocese || '',
                        city: r.cityReg || '',
                        state: r.stateReg || '',
                        years: [],
                    };
                    byId.set(r.instID, s);
                }
                if (r.year != null && s.years[0] !== r.year) {
                    s.years.unshift(r.year);
                    allYears.add(r.year);
                }
            }
            const summaries = [...byId.values()];
            const collator = new Intl.Collator('en', { sensitivity: 'base' });
            const cmp = (a, b) => collator.compare(a, b);
            // Named institutions starting with a letter, then other names, then
            // unnamed ones (grouped by type and place, since they share a label).
            const bucket = s => isUnnamed(s.name) ? 2 : /^[A-Za-z]/.test(s.name) ? 0 : 1;
            const byName = (a, b) => (bucket(a) - bucket(b))
                || (bucket(a) === 2 ? cmp(a.type, b.type) || cmp(a.city, b.city) : cmp(a.name, b.name))
                || (a.ID < b.ID ? -1 : a.ID > b.ID ? 1 : 0);
            const nameOrder = [...summaries].sort(byName);
            const rank = new Map(nameOrder.map((s, i) => [s.ID, i]));
            const ids = list => list.map(s => s.ID);
            return {
                byId,
                years: [...allYears].sort((a, b) => a - b),
                orders: {
                    name: ids(nameOrder),
                    year: ids([...summaries].sort((a, b) =>
                        ((a.years[0] ?? Infinity) - (b.years[0] ?? Infinity)) || rank.get(a.ID) - rank.get(b.ID))),
                    diocese: ids([...summaries].sort((a, b) =>
                        (!a.diocese - !b.diocese) || cmp(a.diocese, b.diocese) || rank.get(a.ID) - rank.get(b.ID))),
                },
            };
        }).catch(err => {
            browseIndexPromise = null;
            throw err;
        });
    }
    return browseIndexPromise;
}

// Placeholder names the almanacs printed for unnamed institutions.
function isUnnamed(name) {
    return /^\s*(|not recorded|\(name not recorded\)|\[?unnamed institution\]?|[—–-])\s*$/i.test(name || '');
}

exports.findAll = async (req, res) => {
    try {
        let {page, size} = req.query;
        if (!page) {
            page = 1;
        };
        if (!size) {
            size = 3;
        };
        let {limit, offset} = getPagination(page, size);
        let { instName, countyOrig, cityOrig, stateOrig, diocese, instStartYear, instEndYear, language, instType, instFunction, persName, instID, religiousOrder, instNote, histCounty, sort } = req.query;

        // Same filters as before, as raw SQL conditions on almanacRecords (ar),
        // personInAlmanacRecords (pia) and orderInAlmanacRecords (oia).
        const conditions = [];
        const replacements = {};
        const like = (column, key, value) => {
            if (!value) return;
            conditions.push(`${column} LIKE :${key}`);
            replacements[key] = `%${value}%`;
        };
        like('ar.instName', 'instName', instName);
        like('ar.diocese_reg', 'diocese', diocese);
        like('ar.countyOrig', 'countyOrig', countyOrig);
        like('ar.cityOrig', 'cityOrig', cityOrig);
        like('ar.stateOrig', 'stateOrig', stateOrig);
        like('ar.language', 'language', language);
        like('ar.instType', 'instType', instType);
        like('ar.instFunction', 'instFunction', instFunction);
        like('ar.instID', 'instID', instID);
        like('pia.name', 'persName', persName);
        // notes: every word must appear, in any order (the column collation
        // makes it case- and accent-insensitive, like the other filters)
        const noteWords = noteTerms(instNote);
        noteWords.forEach((w, i) => like('ar.instNote', `note${i}`, w));
        if (religiousOrder) {
            const order = orderCondition('oia.`order`', religiousOrder);
            conditions.push(order.sql);
            Object.assign(replacements, order.replacements);
        };
        if (instStartYear) {
            conditions.push('ar.year >= :instStartYear');
            replacements.instStartYear = parseInt(instStartYear, 10);
        };
        if (instEndYear) {
            conditions.push('ar.year <= :instEndYear');
            replacements.instEndYear = parseInt(instEndYear, 10);
        };
        const joins = [
            persName ? 'JOIN personInAlmanacRecords pia ON pia.almanacRecordID = ar.ID' : '',
            religiousOrder ? 'JOIN orderInAlmanacRecords oia ON oia.almanacRecordID = ar.ID' : '',
        ].join(' ');
        const filterSql = conditions.length ? `AND ${conditions.join(' AND ')}` : '';

        const index = await loadBrowseIndex();
        let ids = index.orders[sort] || index.orders.name;
        if (conditions.length) {
            const matched = await db.sequelize.query(
                `SELECT DISTINCT ar.instID FROM almanacRecords ar ${joins} WHERE 1=1 ${filterSql}`,
                { replacements, type: db.Sequelize.QueryTypes.SELECT }
            );
            const matchedIds = new Set(matched.map(r => r.instID));
            ids = ids.filter(id => matchedIds.has(id));
        }
        // the historical county an institution lay in, in any year ("Noble" or
        // "Noble, Ohio"), from the tile build's placements
        if (histCounty && String(histCounty).trim()) {
            const { loadPlaces, countyKey } = require('../utils/places');
            const places = await loadPlaces();
            const [name, state] = String(histCounty).split(',').map(x => x.trim());
            const want = countyKey(name), wantState = state ? state.toLowerCase() : '';
            const inCounty = new Set();
            for (const [inst, rows] of places.byInst) {
                if (rows.some(r => r.county && countyKey(r.county.name).startsWith(want)
                    && (!wantState || r.county.state.toLowerCase().startsWith(wantState)))) inCounty.add(inst);
            }
            ids = ids.filter(id => inCounty.has(id) || id.split(/[&=]/).some(part => inCounty.has(part)));
        }
        // Rows summarise each institution as of its latest year, whatever the filters.
        let rows = ids.slice(offset, offset + limit).map(id => index.byId.get(id));
        if (noteWords.length && rows.length) rows = await withNoteSnippets(rows, noteWords);
        res.send({
            count: ids.length,
            rows,
            meta: { years: index.years },
        });
    } catch (error) {
        return res.status(500).json({ message: error.message });
    }
};

/** The words of a note search: quoted phrases kept whole, at most eight. */
function noteTerms(q) {
    if (!q || !String(q).trim()) return [];
    const terms = String(q).match(/"[^"]+"|\S+/g) || [];
    return terms.map(t => t.replace(/"/g, '').trim()).filter(t => t.length > 1).slice(0, 8);
}

/** A string folded for matching, one character for each of the original's (so offsets carry over). */
const fold = s => [...String(s)].map(c => c.normalize('NFD')[0].toLowerCase()).join('');

/**
 * Adds `note` to each row: the latest year's note that matches, cut to a
 * snippet around the first match, with [start, end] of every match in it.
 */
async function withNoteSnippets(rows, words) {
    const conds = words.map((w, i) => `instNote LIKE :w${i}`).join(' AND ');
    const replacements = Object.fromEntries(words.map((w, i) => [`w${i}`, `%${w}%`]));
    replacements.ids = rows.map(r => r.ID);
    const notes = await db.sequelize.query(
        `SELECT instID, year, instNote FROM almanacRecords WHERE instID IN (:ids) AND ${conds} ORDER BY year DESC`,
        { replacements, type: db.Sequelize.QueryTypes.SELECT });
    const latest = new Map();
    for (const n of notes) if (!latest.has(n.instID)) latest.set(n.instID, n);
    const folded = words.map(fold);
    const WIDTH = 220;
    return rows.map(row => {
        const n = latest.get(row.ID);
        if (!n) return row;
        const text = String(n.instNote).replace(/\s+/g, ' ').trim();
        const f = fold(text);
        const first = Math.min(...folded.map(w => f.indexOf(w)).filter(i => i >= 0));
        const start = text.length <= WIDTH ? 0 : Math.max(0, Math.min(first - 60, text.length - WIDTH));
        const end = Math.min(text.length, start + WIDTH);
        const marks = [];
        for (const w of folded) {
            for (let i = f.indexOf(w, start); i >= 0 && i + w.length <= end; i = f.indexOf(w, i + w.length)) {
                marks.push([i - start, i - start + w.length]);
            }
        }
        marks.sort((a, b) => a[0] - b[0]);
        return { ...row, note: { year: Number(n.year), text: text.slice(start, end), before: start > 0, after: end < text.length, marks } };
    });
}

function uniqueBy(arr, keyFn) {
    const seen = new Set();
    return arr.filter(item => {
        const key = keyFn(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
};

exports.findByID = async (req, res) => {
    const id = req.params.id;
    allInstitutionsData = await institution.findAll({
        // fetch raw data from the database
        where: {
            [Op.or]: [
                { ID: id },
                Sequelize.where(
                    Sequelize.literal(`FIND_IN_SET('${id}', REPLACE(\`institution\`.\`ID\`,'&',','))`),
                    { [Op.gt]: 0 })
    ]
        },
        attributes: ['ID'],
        include: [{
                model: almanacRecord,
                as: 'almanacRecord',
                attributes: ['instName', 'year', 'language', 'instType', 'instNote', 'diocese', 'placeName', 'region', 'countyOrig', 'countyReg', 'cityOrig', 'cityReg', 'stateOrig', 'stateReg', 'latitude', 'longitude',
                    'member', 'memberType', 'affiliated', 'attendingFrequency'
                ],
                include: [{
                    model: almanacRecord,
                    as: 'attendingInstitutions',
                    attributes: ['instID', 'instName', 'year'],
                    through: {
                        attributes: ['attendingFrequency', 'note']
                    }}, {
                    model: almanacRecord,
                    as: 'attendedBy',
                    attributes: ['instID', 'instName', 'year'],
                    through: {
                        attributes: ['attendingFrequency', 'note']
                    }}
                    ,{
                    model: person,
                    as: 'personInfo',
                    attributes: ['ID'],
                    through: {
                        model: personInAlmanacRecord,
                        attributes: ['name','title', 'suffix', 'role', 'note', 'isAttending', 'attendingInstID'],
                    }},{
                    model: order,
                    as: 'orders',
                    attributes: ['order'],
                    through: {
                        model: orderInAlmanacRecord,
                        attributes: ['order', 'almanacRecordID']
                    }}
                ]
        }, {
            model: relatedInstitutions,
            as: 'relatedFirst',
            attributes: ['firstID', 'secondID', 'isSibling']
        }, {
            model: relatedInstitutions,
            as: 'relatedSecond',
            attributes: ['firstID', 'secondID', 'isSibling'],
        }
    ]
    });
    console.log('data', allInstitutionsData);

    // compile the metadata for "all years" (the most up-to-date information & all years & all dioceses & all related entries)
    if (allInstitutionsData) {
        processedAllInstitutionsData = [];
        for (data of allInstitutionsData) {
            let processedData = {
                instID: data.dataValues.ID,
                year: [],
                instName: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].instName,
                language: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].language,
                diocese: [],
                instType: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].instType,
                instNote: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].instNote,
                placeName: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].placeName,
                region: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].region,
                countyOrig: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].countyOrig,
                countyReg: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].countyReg,
                cityOrig: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].cityOrig,
                cityReg: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].cityReg,
                stateOrig: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].stateOrig,
                stateReg: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].stateReg,
                latitude: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].latitude,
                longitude: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].longitude,
                member: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].member,
                memberType: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].memberType,
                affiliated: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].affiliated,
                order: data.dataValues.almanacRecord[data.dataValues.almanacRecord.length - 1].orders.map(order => order.order).join(', '),
                attendedBy: [],
                attendingInstitutions: [],
                attendedFrequencies: [],
                relatedInstitutions: [],
                residingPersonInfo: [],
                visitingPersonInfo: [],
            };

            let existingAttendedFrequencies = [];
            let existingAttendingInstIDs = [];
            let existingAttendedByInstIDs = [];
            let existingRelatedInstIDs = [];
            let existingResidingPersonIDs = [];
            let existingVisitingPersonIDs = [];

            // all the (unique) dioceses
            for (const record of data.dataValues.almanacRecord) {
                if (!processedData.diocese.includes(record.diocese)) {
                    processedData.diocese.push(record.diocese);
                }
            };

            // all the (unique) attending institutions, attended by institutions and persons
            for (let i = data.dataValues.almanacRecord.length - 1; i >= 0; i--) {
                let record = data.dataValues.almanacRecord[i];
                if (!processedData.year.includes(record.year)) {
                    processedData.year.push(record.year);
                }

                // Orphan attendance frequency (attended at some cadence, no church named).
                if (record.attendingFrequency) {
                    const freqKey = `${record.year}|${record.attendingFrequency}`;
                    if (!existingAttendedFrequencies.includes(freqKey)) {
                        existingAttendedFrequencies.push(freqKey);
                        processedData.attendedFrequencies.push({ year: record.year, frequency: record.attendingFrequency });
                    }
                }

                for (const attendingInst of record.attendingInstitutions) {
                    if (!existingAttendingInstIDs.includes(attendingInst.instID)) {
                        existingAttendingInstIDs.push(attendingInst.instID);
                        const instDetails = await institution.findAll({
                            where: { ID: attendingInst.instID },
                            attributes: ['ID'],
                            include: [{
                                model: almanacRecord,
                                as: 'almanacRecord',
                                attributes: ['instName', 'year'],
                            }]
                        });
                        let latestInstName = instDetails[0].almanacRecord[instDetails[0].almanacRecord.length - 1].instName;
                        let latestYear = instDetails[0].almanacRecord[instDetails[0].almanacRecord.length - 1].year;
                        //console.log('latestInstName', latestInstName);
                        processedData.attendingInstitutions.push({
                            instID: attendingInst.instID,
                            instName: attendingInst.instName,
                            year: attendingInst.year,
                            attendingFrequency: attendingInst.attendingInstitution.attendingFrequency,
                            note: attendingInst.attendingInstitution.note,
                            latestInstName: latestInstName,
                            latestYear: latestYear
                        });
                        //console.log('processedData.attendingInstitutions', processedData.attendingInstitutions);
                        }};
                
                for (const attendedInst of record.attendedBy) {
                    if (!existingAttendedByInstIDs.includes(attendedInst.instID)) {
                        existingAttendedByInstIDs.push(attendedInst.instID);
                        const instDetails = await institution.findAll({
                            where: { ID: attendedInst.instID },
                            attributes: ['ID'],
                            include: [{
                                model: almanacRecord,
                                as: 'almanacRecord',
                                attributes: ['instName', 'year'],
                            }]
                        });
                        let latestInstName = instDetails[0].almanacRecord[instDetails[0].almanacRecord.length - 1].instName;
                        let latestYear = instDetails[0].almanacRecord[instDetails[0].almanacRecord.length - 1].year;
                        processedData.attendedBy.push({
                            instID: attendedInst.instID,
                            instName: attendedInst.instName,
                            year: attendedInst.year,
                            attendingFrequency: attendedInst.attendingInstitution.attendingFrequency,
                            note: attendedInst.attendingInstitution.note,
                            latestInstName: latestInstName,
                            latestYear: latestYear
                        });}};
                
                for (const person of record.personInfo) {
                    if (!existingResidingPersonIDs.includes(person.ID) && !person.personInAlmanacRecord.isAttending) {
                        existingResidingPersonIDs.push(person.ID);
                        processedData.residingPersonInfo.push(person);
                    } else if (!existingVisitingPersonIDs.includes(person.ID) && person.personInAlmanacRecord.isAttending) {
                        existingVisitingPersonIDs.push(person.ID);
                        if (person.personInAlmanacRecord.attendingInstID) {
                        processedData.attendedBy = processedData.attendedBy.filter(inst => inst.instID !== person.personInAlmanacRecord.attendingInstID);
                        const instDetails = await institution.findAll({
                            where: { ID: person.personInAlmanacRecord.attendingInstID },
                            attributes: ['ID'],
                            include: [{
                                model: almanacRecord,
                                as: 'almanacRecord',
                                attributes: ['instName'],
                            }]
                        });
                        let latestInstName = instDetails[0].almanacRecord[instDetails[0].almanacRecord.length - 1].instName;
                        processedData.visitingPersonInfo.push({
                            ID: person.ID,
                            personInAlmanacRecord: {
                                ...person.personInAlmanacRecord.dataValues,
                                attendingInstName: latestInstName
                            },
                        });
                    } else {
                        processedData.visitingPersonInfo.push(person);
                    }
                }}
            };

            // all the related institutions
            const allRelatedInstitutions = [
                ...data.dataValues.relatedFirst,
                ...data.dataValues.relatedSecond
            ];

            const allRelatedInstIDs = new Set();

            allRelatedInstitutions.forEach(relatedInst => {
                allRelatedInstIDs.add(relatedInst.firstID);
                allRelatedInstIDs.add(relatedInst.secondID);
            });

            const uniqueRelatedInstIDs = Array.from(allRelatedInstIDs);
            existingRelatedInstIDs = uniqueRelatedInstIDs.filter(id => id !== data.dataValues.ID);
            for (const relatedInstID of existingRelatedInstIDs) {
                const relatedInstDetails = await institution.findAll({
                    where: { ID: relatedInstID },
                    attributes: ['ID'],
                    include: [{
                        model: almanacRecord,
                        as: 'almanacRecord',
                        attributes: ['instName', 'year', 'instType'],
                    }]
                });
                let latestInstName = relatedInstDetails[0].almanacRecord[relatedInstDetails[0].almanacRecord.length - 1].instName;
                let latestYear = relatedInstDetails[0].almanacRecord[relatedInstDetails[0].almanacRecord.length - 1].year;
                processedData.relatedInstitutions.push({
                    instID: relatedInstID,
                    instName: latestInstName,
                    year: latestYear,
                    instType: relatedInstDetails[0].almanacRecord[relatedInstDetails[0].almanacRecord.length - 1].instType,
                });
            }
            processedAllInstitutionsData.push(processedData);
        }

        // create a year-instID list for the year buttons so that the correct metadata shows up when clicking on a year button
        const instIDInYearDict = {};
        processedAllInstitutionsData.forEach(d => {
            d.year.forEach(y => {
                if (!instIDInYearDict[y]) {
                    instIDInYearDict[y] = [];
                }
                if (!instIDInYearDict[y].includes(d.instID)) {
                    instIDInYearDict[y].push(d.instID);
                }
            });
        });

        const sortedYears = Object.keys(instIDInYearDict).sort((a, b) => Number(a) - Number(b));
        const latestInstIDs = instIDInYearDict[sortedYears[sortedYears.length - 1]];
        const latestInstitutionData = processedAllInstitutionsData.find(d => latestInstIDs.includes(d.instID));
        
        const combined = {
            ...latestInstitutionData,
            instID: Array.from(new Set(processedAllInstitutionsData.map(d => d.instID))),
            year: Array.from(new Set(processedAllInstitutionsData.flatMap(d => d.year))),
            diocese: Array.from(new Set(processedAllInstitutionsData.flatMap(d => d.diocese))),
            attendedBy: uniqueBy(processedAllInstitutionsData.flatMap(d => d.attendedBy), x => x.instID),
            attendingInstitutions: uniqueBy(processedAllInstitutionsData.flatMap(d => d.attendingInstitutions), x => x.instID),
            relatedInstitutions: uniqueBy(processedAllInstitutionsData.flatMap(d => d.relatedInstitutions), x => x.instID),
            residingPersonInfo: uniqueBy(processedAllInstitutionsData.flatMap(d => d.residingPersonInfo), x => x.ID),
            visitingPersonInfo: uniqueBy(processedAllInstitutionsData.flatMap(d => d.visitingPersonInfo), x => x.ID),
            instIDInYear: instIDInYearDict,
        };
        combined.year.sort((a, b) => a - b);
        res.send(combined);
    }
    else {
        res.status(404).send({
            message: `Cannot find almanacRecord with id=${id}.`
        });
    }
};

exports.findOne = async (req, res) => {
    data = await institution.findOne({
        where: { ID: req.params.id },
        attributes: ['ID'],
        include: [{
            model: almanacRecord,
            as: 'almanacRecord',
            where: { year: req.params.year },
            attributes: ['instName', 'year', 'language', 'instType', 'instNote', 'diocese', 'placeName', 'region', 'countyOrig', 'countyReg', 'cityOrig', 'cityReg', 'stateOrig', 'stateReg', 'latitude', 'longitude',
                'member', 'memberType', 'affiliated', 'attendingFrequency'
            ],
            include: [{
                model: almanacRecord,
                as: 'attendingInstitutions',
                attributes: ['instID', 'instName', 'year'],
                through: {
                    attributes: ['attendingFrequency', 'note']
                }}, {
                model: almanacRecord,
                as: 'attendedBy',
                attributes: ['instID', 'instName', 'year'],
                through: {
                    attributes: ['attendingFrequency', 'note']
                }}
                ,{
                model: person,
                as: 'personInfo',
                attributes: ['ID'],
                through: {
                    model: personInAlmanacRecord,
                    attributes: ['name','title', 'suffix', 'role', 'note', 'isAttending', 'attendingInstID'],
                }}, {
                model: order,
                as: 'orders',
                attributes: ['order'],
                through: {
                    model: orderInAlmanacRecord,
                    attributes: ['order', 'almanacRecordID']
                }}
            ]
        }, {
            model: relatedInstitutions,
            as: 'relatedFirst',
            attributes: ['firstID', 'secondID', 'isSibling']
        }, {
            model: relatedInstitutions,
            as: 'relatedSecond',
            attributes: ['firstID', 'secondID', 'isSibling']
        }], 
});
    if (data) {
        let processedData = {
            instID: [data.dataValues.ID],
            instName: data.dataValues.almanacRecord[0].instName,
            language: data.dataValues.almanacRecord[0].language,
            diocese: [data.dataValues.almanacRecord[0].diocese],
            instType: data.dataValues.almanacRecord[0].instType,
            instNote: data.dataValues.almanacRecord[0].instNote,
            placeName: data.dataValues.almanacRecord[0].placeName,
            region: data.dataValues.almanacRecord[0].region,
            countyOrig: data.dataValues.almanacRecord[0].countyOrig,
            countyReg: data.dataValues.almanacRecord[0].countyReg,
            cityOrig: data.dataValues.almanacRecord[0].cityOrig,
            cityReg: data.dataValues.almanacRecord[0].cityReg,
            stateOrig: data.dataValues.almanacRecord[0].stateOrig,
            stateReg: data.dataValues.almanacRecord[0].stateReg,
            latitude: data.dataValues.almanacRecord[0].latitude,
            longitude: data.dataValues.almanacRecord[0].longitude,
            member: data.dataValues.almanacRecord[0].member,
            memberType: data.dataValues.almanacRecord[0].memberType,
            affiliated: data.dataValues.almanacRecord[0].affiliated,
            year: data.dataValues.almanacRecord[0].year,
            order: data.dataValues.almanacRecord[0].orders.map(order => order.order).join(', '),
            // attended at some cadence, the almanac naming no church: the same shape findByID gives
            attendedFrequencies: data.dataValues.almanacRecord[0].attendingFrequency
                ? [{ year: data.dataValues.almanacRecord[0].year, frequency: data.dataValues.almanacRecord[0].attendingFrequency }]
                : [],
            attendingInstitutions: [],
            attendedBy: [],
            parentInstitutions: [],
            childInstitutions: [],
            siblingInstitutions: [],
            residingPersonInfo: [],
            visitingPersonInfo: [],
        };

        // attending institutions, attended by institutions and persons
        for (const attendingInst of data.dataValues.almanacRecord[0].attendingInstitutions) {
            const instDetails = await institution.findAll({
                where: { ID: attendingInst.instID },
                attributes: ['ID'],
                include: [{
                    model: almanacRecord,
                    as: 'almanacRecord',
                    attributes: ['instName', 'year'],
                }]
            });
            let latestInstName = instDetails[0].almanacRecord[instDetails[0].almanacRecord.length - 1].instName;
            let latestYear = instDetails[0].almanacRecord[instDetails[0].almanacRecord.length - 1].year;
            processedData.attendingInstitutions.push({
                instID: attendingInst.instID,
                instName: attendingInst.instName,
                year: attendingInst.year,
                attendingFrequency: attendingInst.attendingInstitution.attendingFrequency,
                note: attendingInst.attendingInstitution.note,
                latestInstName: latestInstName,
                latestYear: latestYear
            });
        }

        for (const attendedInst of data.dataValues.almanacRecord[0].attendedBy) {
            const instDetails = await institution.findAll({
                where: { ID: attendedInst.instID },
                attributes: ['ID'],
                include: [{
                    model: almanacRecord,
                    as: 'almanacRecord',
                    attributes: ['instName', 'year'],
                }]
            });
            let latestInstName = instDetails[0].almanacRecord[instDetails[0].almanacRecord.length - 1].instName;
            let latestYear = instDetails[0].almanacRecord[instDetails[0].almanacRecord.length - 1].year;
            processedData.attendedBy.push({
                instID: attendedInst.instID,
                instName: attendedInst.instName,
                year: attendedInst.year,
                attendingFrequency: attendedInst.attendingInstitution.attendingFrequency,
                note: attendedInst.attendingInstitution.note,
                latestInstName: latestInstName,
                latestYear: latestYear
            });}

        for (const person of data.dataValues.almanacRecord[0].personInfo) {
            if (!person.personInAlmanacRecord.isAttending) {
                processedData.residingPersonInfo.push(person);
            } else {
                if (person.personInAlmanacRecord.attendingInstID) {
                    processedData.attendedBy = processedData.attendedBy.filter(inst => inst.instID !== person.personInAlmanacRecord.attendingInstID);
                    const instDetails = await institution.findAll({
                        where: { ID: person.personInAlmanacRecord.attendingInstID },
                        attributes: ['ID'],
                        include: [{
                            model: almanacRecord,
                            as: 'almanacRecord',
                            attributes: ['instName'],
                        }]
                    });
                    let latestInstName = instDetails[0].almanacRecord[instDetails[0].almanacRecord.length - 1].instName;
                    processedData.visitingPersonInfo.push({
                        ID: person.ID,
                        personInAlmanacRecord: {
                            ...person.personInAlmanacRecord.dataValues,
                            attendingInstName: latestInstName
                        },
                    });
                } else {
                    processedData.visitingPersonInfo.push(person);
                }
            }
        };

        const parentInstitutions = [
            ...data.dataValues.relatedSecond.filter(rel => rel.isSibling === false)
        ]

        const childInstitutions = [
            ...data.dataValues.relatedFirst.filter(rel => rel.isSibling === false)
        ]

        const siblingInstitutions = [
            ...data.dataValues.relatedFirst.filter(rel => rel.isSibling === true),
            ...data.dataValues.relatedSecond.filter(rel => rel.isSibling === true)
        ]

        const allParentInstIDs = new Set(parentInstitutions.map(rel => rel.firstID));
        const allChildInstIDs = new Set(childInstitutions.map(rel => rel.secondID));
        const allSiblingInstIDs = new Set();

        siblingInstitutions.forEach(rel => {
            allSiblingInstIDs.add(rel.firstID);
            allSiblingInstIDs.add(rel.secondID);
        });

        const uniqueParentInstIDs = Array.from(allParentInstIDs).filter(id => id !== data.dataValues.ID);
        const uniqueChildInstIDs = Array.from(allChildInstIDs).filter(id => id !== data.dataValues.ID);
        const uniqueSiblingInstIDs = Array.from(allSiblingInstIDs).filter(id => id !== data.dataValues.ID);

        for (const parentInstID of uniqueParentInstIDs) {
            const parentInstDetails = await institution.findAll({
                where: { ID: parentInstID },
                attributes: ['ID'],
                include: [{
                    model: almanacRecord,
                    as: 'almanacRecord',
                    where: {year: req.params.year},
                    attributes: ['instName', 'year', 'instType'],
                }]
            });
            if (parentInstDetails.length !== 0) {
                processedData.parentInstitutions.push({
                    instID: parentInstID,
                    instName: parentInstDetails[0].almanacRecord[0].instName,
                    year: parentInstDetails[0].almanacRecord[0].year,
                    instType: parentInstDetails[0].almanacRecord[0].instType
                });
        }
        }

        for (const childInstID of uniqueChildInstIDs) {
            const childInstDetails = await institution.findAll({
                where: { ID: childInstID },
                attributes: ['ID'],
                include: [{
                    model: almanacRecord,
                    as: 'almanacRecord',
                    where: {year: req.params.year},
                    attributes: ['instName', 'year', 'instType'],
                }]
            });
            if (childInstDetails.length !== 0) {
                processedData.childInstitutions.push({
                    instID: childInstID,
                    instName: childInstDetails[0].almanacRecord[0].instName,
                    year: childInstDetails[0].almanacRecord[0].year,
                    instType: childInstDetails[0].almanacRecord[0].instType
                });
        }
        };

        for (const siblingInstID of uniqueSiblingInstIDs) {
            const siblingInstDetails = await institution.findAll({
                where: { ID: siblingInstID },
                attributes: ['ID'],
                include: [{
                    model: almanacRecord,
                    as: 'almanacRecord',
                    where: {year: req.params.year},
                    attributes: ['instName', 'year', 'instType'],
                }]
            });
            if (siblingInstDetails.length !== 0) {
                processedData.siblingInstitutions.push({
                    instID: siblingInstID,
                    instName: siblingInstDetails[0].almanacRecord[0].instName,
                    year: siblingInstDetails[0].almanacRecord[0].year,
                    instType: siblingInstDetails[0].almanacRecord[0].instType
                });
        }
        };

        res.send(processedData);
    } else {
        res.status(404).send({
            message: `Cannot find almanacRecord with id=${req.params.id}.`
        });
    }
};

exports.getPersonNetwork = async (req, res) => {
    const id = req.params.id;
    const params = parseNetworkParams(req.query);
    if (params.error) {
        return res.status(400).json({ message: params.error });
    }
    const { startYear, endYear } = params;

    const yearClause = (alias) => {
        if (startYear && endYear) return `AND ${alias}.year BETWEEN :startYear AND :endYear`;
        if (startYear) return `AND ${alias}.year >= :startYear`;
        if (endYear)   return `AND ${alias}.year <= :endYear`;
        return '';
    };
    const replacements = { targetInstID: id, startYear, endYear };

    try {
        // Get the most recent name for the target institution
        const [targetRows] = await db.sequelize.query(
            `SELECT instName
             FROM \`almanacRecords\`
             WHERE instID = :targetInstID
             ORDER BY year DESC
             LIMIT 1`,
            { replacements, type: db.Sequelize.QueryTypes.SELECT }
        );

        if (!targetRows) {
            return res.status(404).json({ message: `Cannot find institution with id=${id}.` });
        }

        // For each person who appeared at the target institution within the time window,
        // find every other institution that same person appeared at, and count distinct persons per pair.
        const edges = await db.sequelize.query(
            `SELECT
                ar2.instID AS instID,
                (
                    SELECT sub.instName
                    FROM \`almanacRecords\` sub
                    WHERE sub.instID = ar2.instID
                    ORDER BY sub.year DESC
                    LIMIT 1
                ) AS instName,
                COUNT(DISTINCT piar1.persID) AS weight
             FROM \`personInAlmanacRecords\` piar1
             JOIN \`almanacRecords\` ar1  ON piar1.almanacRecordID = ar1.ID ${yearClause('ar1')}
             JOIN \`personInAlmanacRecords\` piar2 ON piar2.persID = piar1.persID
             JOIN \`almanacRecords\` ar2  ON piar2.almanacRecordID = ar2.ID AND ar2.year = ar1.year
             WHERE ar1.instID = :targetInstID
               AND ar2.instID != :targetInstID
             GROUP BY ar2.instID
             ORDER BY weight DESC`,
            { replacements, type: db.Sequelize.QueryTypes.SELECT }
        );

        const nodes = [
            {
                id: id,
                label: targetRows.instName,
                isTarget: true,
                routeSegment: 'institutions',
                color: { border: '#003B1F', background: '#003B1F' },
                font: { color: '#ffffff', strokeColor: '#003B1F' },
                size: 30,
                borderWidth: 3
            },
            ...edges.map(row => ({
                id: row.instID,
                label: row.instName,
                isTarget: false,
                routeSegment: 'institutions'
            }))
        ];

        const edgeList = edges.map(row => ({
            from: id,
            to: row.instID,
            weight: Number(row.weight),
            value: Number(row.weight),
            label: String(row.weight)
        }));

        // Find pairwise shared-person counts among all neighbor institutions (excluding target)
        const neighborIDs = edges.map(row => row.instID);
        if (neighborIDs.length > 1) {
            const neighborEdges = await db.sequelize.query(
                `SELECT
                    ar1.instID AS instID1,
                    ar2.instID AS instID2,
                    COUNT(DISTINCT piar1.persID) AS weight
                 FROM \`personInAlmanacRecords\` piar1
                 JOIN \`almanacRecords\` ar1  ON piar1.almanacRecordID = ar1.ID ${yearClause('ar1')}
                 JOIN \`personInAlmanacRecords\` piar2 ON piar2.persID = piar1.persID
                 JOIN \`almanacRecords\` ar2  ON piar2.almanacRecordID = ar2.ID AND ar2.year = ar1.year
                 WHERE ar1.instID IN (:neighborIDs)
                   AND ar2.instID IN (:neighborIDs)
                   AND ar1.instID < ar2.instID
                 GROUP BY ar1.instID, ar2.instID
                 HAVING weight > 0`,
                { replacements: { ...replacements, neighborIDs }, type: db.Sequelize.QueryTypes.SELECT }
            );

            for (const row of neighborEdges) {
                edgeList.push({
                    from: row.instID1,
                    to: row.instID2,
                    weight: Number(row.weight),
                    value: Number(row.weight),
                    label: String(row.weight)
                });
            }
        }

        res.send({ nodes, edges: edgeList });
    } catch (error) {
        return res.status(500).json({ message: error.message });
    }
};

// Year-by-year view of one institution for its record page: what each
// almanac year recorded (name, type, diocese, place) and who was listed there
// that year. Branching ids (A&B) match like findByID.
exports.getTimeline = async (req, res) => {
    const id = req.params.id;
    const rows = await db.sequelize.query(
        `SELECT ar.year, ar.instID, ar.instName, ar.instType, ar.diocese, ar.diocese_reg, ar.cityReg, ar.stateReg,
                pia.persID, pia.name, pia.title, pia.suffix, pia.role, pia.isAttending, pia.attendingInstID,
                att.instName AS attendingInstName, att.instType AS attendingInstType
           FROM almanacRecords ar
           LEFT JOIN personInAlmanacRecords pia ON pia.almanacRecordID = ar.ID
           LEFT JOIN almanacRecords att ON att.instID = pia.attendingInstID AND att.year = ar.year
          WHERE ar.instID = :id OR FIND_IN_SET(:id, REPLACE(ar.instID, '&', ',')) > 0
          ORDER BY ar.year, pia.lastName, pia.name`,
        { replacements: { id }, type: db.Sequelize.QueryTypes.SELECT }
    );
    if (!rows.length) {
        return res.status(404).json({ message: `Cannot find institution with id=${id}.` });
    }
    const years = [];
    for (const r of rows) {
        let y = years[years.length - 1];
        if (!y || y.year !== r.year || y.instID !== r.instID) {
            y = {
                year: r.year,
                instID: r.instID,
                name: r.instName || '',
                type: r.instType || '',
                diocese: r.diocese || '',
                // the diocese it was listed under that year, by id (name variants merge)
                dioceseId: dioceses.dioceseIdAsListed(r.instID, r.diocese, r.diocese_reg) || '',
                city: r.cityReg || '',
                state: r.stateReg || '',
                people: [],
            };
            years.push(y);
        }
        if (r.persID) {
            y.people.push({
                ID: r.persID,
                name: r.name || '',
                title: r.title || '',
                suffix: r.suffix || '',
                role: r.role || '',
                isAttending: !!r.isAttending,
                attendingInstID: r.attendingInstID || '',
                attendingInstName: r.attendingInstName || '',
                attendingInstType: r.attendingInstType || '',
            });
        }
    }
    // each diocese it was listed under: its name today, and which of the
    // institution's years that see existed (dioceses-by-year.csv; `known` false
    // for an id the timeline doesn't have, where existence can't be said)
    const listedYears = [...new Set(years.map(y => y.year))];
    const sees = [...new Set(years.map(y => y.dioceseId).filter(Boolean))].map(id => {
        const d = dioceses.meta(id);
        return { id, name: d ? d.displayName : '', known: !!d, existed: d ? listedYears.filter(y => d.existsYears.has(y)) : [] };
    });
    res.send({ years, dioceses: sees });
};

// What the record page's map draws around an institution, for one year
// (?year=) or across all its years:
//   places      where it stood ({year, lat, lng})
//   links       the places tied to it by circuits, each with coordinates:
//               dir 'out' = served from here (stations it attended, places its
//               priests visited), 'in' = it was served from there; via
//               'station' (the attending table) and/or 'priest' (a priest
//               listed as visiting), with the years, a frequency when the
//               almanac printed one, and up to three priests' names
//   neighbours  other institutions listed within ~50 km that year (year only)
//   see         the cathedral of its diocese (instID prefix) that year
const mapCache = new Map();
exports.getMap = async (req, res) => {
    const id = req.params.id;
    const yearParam = parseIntParam(req.query.year, 'year');
    if (yearParam.error) {
        return res.status(400).json({ message: yearParam.error });
    }
    const year = yearParam.value;
    const key = `${id}|${year ?? ''}`;
    if (mapCache.has(key)) return res.send(mapCache.get(key));

    const q = (sql, replacements) => db.sequelize.query(sql, { replacements, type: db.Sequelize.QueryTypes.SELECT });
    // this institution's records: its own id, or a branch id that includes it
    const self = (alias) => `(${alias}.instID = :id OR FIND_IN_SET(:id, REPLACE(${alias}.instID, '&', ',')) > 0)`
        + (year ? ` AND ${alias}.year = :year` : '');
    const r = { id, year };
    const place = 'instID, instName, instType, latitude, longitude, year, cityReg, placeName';

    const [places, stations, servers, visitsOut, visitsIn] = await Promise.all([
        q(`SELECT year, latitude AS lat, longitude AS lng FROM almanacRecords me
            WHERE ${self('me')} AND latitude IS NOT NULL ORDER BY year`, r),
        // stations it attended
        q(`SELECT st.instID, st.instName, st.instType, st.latitude, st.longitude, st.year, st.cityReg, st.placeName, a.attendingFrequency AS frequency
             FROM attendingInstitutions a
             JOIN almanacRecords me ON me.ID = a.attendingInstRecordID
             JOIN almanacRecords st ON st.ID = a.attendedInstRecordID
            WHERE ${self('me')}`, r),
        // the institution that attended it
        q(`SELECT big.instID, big.instName, big.instType, big.latitude, big.longitude, big.year, big.cityReg, big.placeName, a.attendingFrequency AS frequency
             FROM attendingInstitutions a
             JOIN almanacRecords me ON me.ID = a.attendedInstRecordID
             JOIN almanacRecords big ON big.ID = a.attendingInstRecordID
            WHERE ${self('me')}`, r),
        // places its priests were listed as visiting
        q(`SELECT ar.instID, ar.instName, ar.instType, ar.latitude, ar.longitude, ar.year, ar.cityReg, ar.placeName, pia.name AS priest
             FROM personInAlmanacRecords pia
             JOIN almanacRecords ar ON ar.ID = pia.almanacRecordID
            WHERE pia.isAttending = 1 AND pia.attendingInstID = :id` + (year ? ' AND ar.year = :year' : ''), r),
        // priests listed here as visiting from elsewhere
        q(`SELECT home.instID, home.instName, home.instType, home.latitude, home.longitude, home.year, home.cityReg, home.placeName, pia.name AS priest
             FROM personInAlmanacRecords pia
             JOIN almanacRecords me ON me.ID = pia.almanacRecordID
             JOIN almanacRecords home ON home.instID = pia.attendingInstID AND home.year = me.year
            WHERE pia.isAttending = 1 AND ${self('me')}`, r),
    ]);

    const links = new Map();
    const add = (rows, dir, via) => {
        for (const x of rows) {
            if (!x.latitude || !x.longitude || x.instID === id) continue;
            const k = `${dir}|${x.instID}`;
            let l = links.get(k);
            if (!l) {
                l = { instID: x.instID, name: '', type: '', place: '', lat: 0, lng: 0, dir, via: [], years: [], frequency: '', priests: [] };
                links.set(k, l);
            }
            if (!l.years.length || x.year >= Math.max(...l.years)) {  // latest year's name and place win
                Object.assign(l, { name: x.instName || '', type: x.instType || '', place: x.cityReg || x.placeName || '', lat: x.latitude, lng: x.longitude });
            }
            if (!l.years.includes(x.year)) l.years.push(x.year);
            if (!l.via.includes(via)) l.via.push(via);
            if (x.frequency && !l.frequency) l.frequency = x.frequency;
            if (x.priest && l.priests.length < 3 && !l.priests.includes(x.priest)) l.priests.push(x.priest);
        }
    };
    add(stations, 'out', 'station');
    add(visitsOut, 'out', 'priest');
    add(servers, 'in', 'station');
    add(visitsIn, 'in', 'priest');
    for (const l of links.values()) l.years.sort((a, b) => a - b);

    let neighbours = [];
    const here = places[places.length - 1];
    if (year && here) {
        const linked = new Set([...links.values()].map(l => l.instID));
        const rows = await q(`SELECT ${place} FROM almanacRecords
            WHERE year = :year AND latitude BETWEEN :s AND :n AND longitude BETWEEN :w AND :e
              AND NOT (instID = :id OR FIND_IN_SET(:id, REPLACE(instID, '&', ',')) > 0)
            LIMIT 600`, { id, year, s: here.lat - 0.45, n: here.lat + 0.45, w: here.lng - 0.6, e: here.lng + 0.6 });
        const seen = new Set();
        neighbours = rows.filter(x => !linked.has(x.instID) && !seen.has(x.instID) && seen.add(x.instID))
            .map(x => ({ instID: x.instID, name: x.instName || '', type: x.instType || '', place: x.cityReg || x.placeName || '', lat: x.latitude, lng: x.longitude }));
    }

    const [see] = await q(`SELECT ${place} FROM almanacRecords
        WHERE instType = 'cathedral' AND latitude IS NOT NULL
          AND SUBSTRING_INDEX(instID, '.', 2) = SUBSTRING_INDEX(:id, '.', 2)` + (year ? ' AND year <= :year' : '')
        + ' ORDER BY year DESC LIMIT 1', r);

    const out = {
        places,
        links: [...links.values()],
        neighbours,
        see: see ? { instID: see.instID, name: see.instName || '', place: see.cityReg || see.placeName || '', lat: see.latitude, lng: see.longitude } : null,
    };
    if (mapCache.size > 2000) mapCache.clear();
    mapCache.set(key, out);
    res.send(out);
};

// GET /api/institution/:id/succession — everyone listed as resident here, in
// order, with the years and roles, and (from utils/careers.js) the post each
// came from just before and went to just after: the record page's ladder.
//   people  [{persID, name, title, years, roles, cameFrom, wentTo}]
//           cameFrom/wentTo: {instID, name, type, year} or null
exports.getSuccession = async (req, res) => {
    const id = req.params.id;
    const rows = await db.sequelize.query(
        `SELECT pia.persID, pia.name, pia.title, pia.role, ar.year
           FROM personInAlmanacRecords pia
           JOIN almanacRecords ar ON ar.ID = pia.almanacRecordID
          WHERE pia.isAttending = 0 AND pia.persID IS NOT NULL
            AND (ar.instID = :id OR FIND_IN_SET(:id, REPLACE(ar.instID, '&', ',')) > 0)
          ORDER BY ar.year`,
        { replacements: { id }, type: db.Sequelize.QueryTypes.SELECT }
    );
    const people = new Map();
    for (const r of rows) {
        let p = people.get(r.persID);
        if (!p) people.set(r.persID, p = { persID: r.persID, name: '', title: '', years: [], roles: [], cameFrom: null, wentTo: null });
        p.name = r.name || p.name;
        p.title = r.title || p.title;
        if (!p.years.includes(r.year)) p.years.push(r.year);
        if (r.role && !p.roles.includes(r.role)) p.roles.push(r.role);
    }
    const here = (inst) => inst === id || String(inst).split('&').includes(id);
    for (const m of await loadMoves()) {
        const arrive = here(m.to.inst) && !here(m.from.inst) && people.get(m.pers);
        const leave = here(m.from.inst) && !here(m.to.inst) && people.get(m.pers);
        const post = (x, year) => ({ instID: x.inst, name: x.name, type: x.type, year });
        // the move into the first stay, and out of the last
        if (arrive && m.y2 === arrive.years[0]) arrive.cameFrom = post(m.from, m.y1);
        if (leave && m.y1 === leave.years[leave.years.length - 1]) leave.wentTo = post(m.to, m.y2);
    }
    res.send({ people: [...people.values()].sort((a, b) => a.years[0] - b.years[0] || a.name.localeCompare(b.name)) });
};

exports.getDendrogramData = async (req, res) => {
    const targetID = req.params.id;
    const yearParam = parseIntParam(req.query.year, 'year');
    if (yearParam.error) {
        return res.status(400).json({ message: yearParam.error });
    }
    const year = yearParam.value;

    try {
        const targetExists = await institution.findOne({ where: { ID: targetID }, attributes: ['ID'] });
        if (!targetExists) {
            return res.status(404).json({ message: `Cannot find institution with id=${targetID}.` });
        }

        /* Load relationships, optionally filtered to a specific almanac year.
        relatedInstitutions.almanacRecordID -> almanacRecord.ID -> almanacRecord.year */
        const findAllOptions = {
            attributes: ['firstID', 'secondID', 'isSibling']
        };
        if (year) {
            findAllOptions.include = [{
                model: almanacRecord,
                as: 'almanacRecord',
                attributes: [],
                where: { year },
                required: true
            }];
        }
        const allRels = await relatedInstitutions.findAll(findAllOptions);

        /* Build deduplicated relationship maps
        isSibling=false: firstID is parent, secondID is child
        isSibling=true:  firstID and secondID are siblings */
        const parentOf = {}; 
        const childrenOf = {};
        const siblingsOf = {};

        for (const rel of allRels) {
            const a = rel.firstID, b = rel.secondID;
            if (!rel.isSibling) {
                parentOf[b] = a;
                if (!childrenOf[a]) childrenOf[a] = new Set();
                childrenOf[a].add(b);
            } else {
                if (!siblingsOf[a]) siblingsOf[a] = new Set();
                if (!siblingsOf[b]) siblingsOf[b] = new Set();
                siblingsOf[a].add(b);
                siblingsOf[b].add(a);
            }
        }

        // BFS in all directions (up, down, sideways) from the target
        // to find the full connected family of institutions
        const connected = new Set();
        const queue = [targetID];
        while (queue.length > 0) {
            const current = queue.shift();
            if (connected.has(current)) continue;
            connected.add(current);
            if (parentOf[current]) queue.push(parentOf[current]);
            for (const c of (childrenOf[current] || [])) queue.push(c);
            for (const s of (siblingsOf[current] || [])) queue.push(s);
        }

        /* Re-parent nodes whose ID naming convention implies a closer parent than
        what the DB recorded. The DB sometimes stores a grandparent relationship
        (e.g. phi.pa.0006 → phi.pa.0006_02.01) when the ID suffix structure
        makes the real parent clear (phi.pa.0006_02 → phi.pa.0006_02.01).
        Only re-parent when the implied parent actually exists in the connected family. */
        function getImpliedParent(instID) {
            if (instID.includes(' & ')) return null;
            // Level 2 child:  city.state.NNNN_NN.NN  →  city.state.NNNN_NN
            const level2 = instID.match(/^(.+_\d+)\.\d+$/);
            if (level2) return level2[1];
            // Level 1 child:  city.state.NNNN_NN     →  city.state.NNNN
            const level1 = instID.match(/^(.+)_\d+$/);
            if (level1) return level1[1];
            return null;
        }

        for (const nodeID of connected) {
            const impliedParentID = getImpliedParent(nodeID);
            if (!impliedParentID || !connected.has(impliedParentID)) continue;
            const dbParentID = parentOf[nodeID];
            if (dbParentID === impliedParentID) continue; // already correct
            // Remove from the DB-recorded parent's children
            if (dbParentID && childrenOf[dbParentID]) {
                childrenOf[dbParentID].delete(nodeID);
            }
            // Attach to the implied (closer) parent
            if (!childrenOf[impliedParentID]) childrenOf[impliedParentID] = new Set();
            childrenOf[impliedParentID].add(nodeID);
            parentOf[nodeID] = impliedParentID;
        }

        // True roots = nodes in the connected family that have no parent
        // within that family (i.e. top of the chain)
        const trueRoots = Array.from(connected).filter(id =>
            !parentOf[id] || !connected.has(parentOf[id])
        );

        // Fetch the instName/year for an institution (cached).
        // If a year filter is active, resolve the most recent name at or before that year.
        const nameCache = {};
        async function getLatestName(instID) {
            if (nameCache[instID]) return nameCache[instID];
            const whereClause = { instID };
            if (year) whereClause.year = { [Op.lte]: year };
            const rec = await almanacRecord.findOne({
                where: whereClause,
                attributes: ['instName', 'year'],
                order: [['year', 'DESC']]
            });
            nameCache[instID] = rec
                ? { instName: rec.instName, year: rec.year }
                : { instName: instID, year: null };
            return nameCache[instID];
        }

        /* Recursively build the d3-hierarchy tree downward from a node,
        staying within the connected family to avoid pulling unrelated subtrees*/
        async function buildNode(instID, visited = new Set()) {
            if (visited.has(instID)) return null; // cycle guard
            visited.add(instID);

            const { instName, year } = await getLatestName(instID);
            const node = { name: instName, instID, year };

            const childIDs = [...(childrenOf[instID] || [])].filter(id => connected.has(id));
            if (childIDs.length > 0) {
                const childNodes = await Promise.all(
                    childIDs.map(cid => buildNode(cid, new Set(visited)))
                );
                node.children = childNodes.filter(Boolean);
            }
            return node;
        }

        let tree;
        if (trueRoots.length === 1) {
            tree = await buildNode(trueRoots[0]);
        } else {
            /* Multiple roots connected only via sibling links (no common parent in DB).
            Wrap them in a virtual grouping node so d3 always gets a single root. */
            const rootNodes = await Promise.all(trueRoots.map(id => buildNode(id)));
            const { instName, year } = await getLatestName(targetID);
            tree = {
                name: instName,
                instID: targetID,
                year,
                virtual: true,
                children: rootNodes.filter(Boolean)
            };
        }

        res.send(tree);
    } catch (error) {
        return res.status(500).json({ message: error.message });
    }
};

exports.delete = (req, res) => {
    const id = req.params.instID;
    institution.destroy({
        where: { instID: id }
    })
    .then(data => {
        if (!data) {
            res.status(404).send({
                message: `Cannot delete almanacRecord with id=${id}. Maybe almanacRecord was not found!`
            });
        } else {
            res.send({
                message: "almanacRecord was deleted successfully!"
            });
        }
    }).catch(err => {
        res.status(500).send({
            message: "Could not delete almanacRecord with id=" + id
        });
    });
};