// How far is too far for a mission circuit, by state: Data Issues' "Circuits
// too long to ride" flags a station attended from farther than the limit of
// the state the attending church is in (5 miles in Rhode Island, 100 in
// Texas). The limits are the team's, in server/data/circuit-limits.csv, read
// as it comes: a row per state as `name,code,miles`, no header needed (a row
// whose miles is not a number is skipped and reported). A row named
// "Default" sets the limit where the attending church's state is not given
// or not in the file; without one, the largest limit in the file is used.
// Read once per process: rebuild the API after editing the CSV.

const fs = require('fs');
const path = require('path');
const { parseCsv } = require('./links');

const LIMITS_PATH = process.env.CIRCUIT_LIMITS || path.join(__dirname, '..', 'data', 'circuit-limits.csv');
const LIMITS_FILE = 'server/data/circuit-limits.csv';
/** Used only where the file is missing or gives no limit at all: the old flat rule. */
const NO_FILE_MILES = 500;

// state names to postal codes, for reading the file (a row is read by its
// name first, so a mistyped code does not send it to another state)
const STATES = {
    'alabama': 'AL', 'alaska': 'AK', 'arizona': 'AZ', 'arkansas': 'AR', 'california': 'CA', 'colorado': 'CO',
    'connecticut': 'CT', 'delaware': 'DE', 'district of columbia': 'DC', 'dc': 'DC', 'florida': 'FL', 'georgia': 'GA',
    'hawaii': 'HI', 'idaho': 'ID', 'illinois': 'IL', 'indiana': 'IN', 'iowa': 'IA', 'kansas': 'KS', 'kentucky': 'KY',
    'louisiana': 'LA', 'maine': 'ME', 'maryland': 'MD', 'massachusetts': 'MA', 'michigan': 'MI', 'minnesota': 'MN',
    'mississippi': 'MS', 'missouri': 'MO', 'montana': 'MT', 'nebraska': 'NE', 'nevada': 'NV', 'new hampshire': 'NH',
    'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', 'ohio': 'OH',
    'oklahoma': 'OK', 'oregon': 'OR', 'pennsylvania': 'PA', 'rhode island': 'RI', 'south carolina': 'SC',
    'south dakota': 'SD', 'tennessee': 'TN', 'texas': 'TX', 'utah': 'UT', 'vermont': 'VT', 'virginia': 'VA',
    'washington': 'WA', 'west virginia': 'WV', 'wisconsin': 'WI', 'wyoming': 'WY',
};
const CODES = new Set(Object.values(STATES));
const NAME_OF = Object.fromEntries(Object.entries(STATES).filter(([n]) => n !== 'dc')
    .map(([n, c]) => [c, n.replace(/\b[a-z]/g, l => l.toUpperCase()).replace(' Of ', ' of ')]));
const key = s => String(s || '').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();

let _limits = null;

/**
 * {byState: Map(code -> miles), fallback: miles, fallbackFrom: 'row' | 'largest' | 'none',
 *  states: [{state, name, miles}] (by name), warnings: [text], file}
 */
function loadLimits() {
    if (_limits) return _limits;
    const byState = new Map();
    const warnings = [];
    let fallback = null;
    let rows = [];
    try {
        rows = parseCsv(fs.readFileSync(LIMITS_PATH, 'utf8').replace(/^﻿/, ''));
    } catch {
        warnings.push(`${LIMITS_FILE} could not be read: every circuit is held to ${NO_FILE_MILES} miles.`);
    }
    rows.forEach((r, i) => {
        const name = (r[0] ?? '').trim(), code = (r[1] ?? '').trim().toUpperCase(), miles = Number((r[2] ?? '').trim());
        const given = [name, r[1], r[2]].map(v => (v ?? '').trim()).join(',');
        if (!(miles > 0)) {
            // a header row is not a fault
            if (!(i === 0 && /miles|distance|limit|far/i.test(r[2] ?? ''))) warnings.push(`Row "${given}": the miles are not a number, so it is left out.`);
            return;
        }
        if (/^(default|other|others|all others?|elsewhere|\*)$/i.test(name)) { fallback = miles; return; }
        const byName = STATES[key(name)];
        const state = byName || (CODES.has(code) ? code : '');
        if (!state) { warnings.push(`Row "${given}": neither the name nor the code is a state's, so it is left out.`); return; }
        if (byName && code !== byName) {
            warnings.push(`Row "${given}": the code should be ${byName}${CODES.has(code) ? ` (${code} is ${NAME_OF[code]}'s)` : ''}; read by its name, as ${NAME_OF[byName]}.`);
        }
        if (byState.has(state)) warnings.push(`Row "${given}": ${NAME_OF[state]} is in the file twice; the later row (${miles} miles) is used.`);
        byState.set(state, miles);
    });
    let fallbackFrom = 'row';
    if (fallback === null) {
        fallbackFrom = byState.size ? 'largest' : 'none';
        fallback = byState.size ? Math.max(...byState.values()) : NO_FILE_MILES;
    }
    _limits = {
        byState, fallback, fallbackFrom, warnings, file: LIMITS_FILE,
        states: [...byState].map(([state, miles]) => ({ state, name: NAME_OF[state], miles })).sort((a, b) => a.name.localeCompare(b.name)),
    };
    return _limits;
}

/** The state a record gives for itself, as a postal code: the standardised column, else as printed; '' if neither is a state. */
function stateOf(stateReg, stateOrig) {
    for (const v of [stateReg, stateOrig]) {
        const s = String(v || '').trim();
        if (CODES.has(s.toUpperCase())) return s.toUpperCase();
        if (STATES[key(s)]) return STATES[key(s)];
    }
    return '';
}

/** {miles, state} for a circuit attended from a church in that state; state is '' where the fallback applied. */
function limitFor(state) {
    const { byState, fallback } = loadLimits();
    return byState.has(state) ? { miles: byState.get(state), state } : { miles: fallback, state: '' };
}

module.exports = { loadLimits, limitFor, stateOf, NAME_OF };
