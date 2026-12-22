const MIN_PER_DAY = 1440;
/** 'YYYY-MM-DD' → nombre de jours depuis 1970-01-01 (calendrier civil, sans fuseau). */
function dayNumber(date) {
    const [y, m, d] = parseISODate(date);
    return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}
function fromDayNumber(n) {
    const dt = new Date(n * 86400000);
    return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}
function parseISODate(date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!m)
        throw new Error(`Date invalide : ${date}`);
    const y = +m[1], mo = +m[2], d = +m[3];
    if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo))
        throw new Error(`Date invalide : ${date}`);
    return [y, mo, d];
}
function isValidISODate(date) {
    try {
        parseISODate(date);
        return true;
    }
    catch {
        return false;
    }
}
function daysInMonth(year, month) {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
/** 0 = dimanche … 6 = samedi. */
function weekdayOf(date) {
    const n = typeof date === 'number' ? date : dayNumber(date);
    return ((n % 7) + 7 + 4) % 7; // 1970-01-01 était un jeudi
}
/** Lundi de la semaine (calendrier français, lundi → dimanche). */
function mondayOf(date) {
    const n = dayNumber(date);
    const wd = weekdayOf(n);
    return fromDayNumber(n - ((wd + 6) % 7));
}
function addDays(date, days) {
    return fromDayNumber(dayNumber(date) + days);
}
function parseHHMM(t) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(t);
    if (!m)
        throw new Error(`Heure invalide : ${t}`);
    const h = +m[1], mi = +m[2];
    if (h > 24 || mi > 59 || (h === 24 && mi !== 0))
        throw new Error(`Heure invalide : ${t}`);
    return h * 60 + mi;
}
function isValidHHMM(t) {
    if (!t)
        return false;
    try {
        parseHHMM(t);
        return true;
    }
    catch {
        return false;
    }
}
function toHHMM(min) {
    const m = ((min % MIN_PER_DAY) + MIN_PER_DAY) % MIN_PER_DAY;
    return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}
function pad(n) {
    return n < 10 ? `0${n}` : `${n}`;
}
/** Durée en minutes → '11h15'. */
function formatDuration(min) {
    const sign = min < 0 ? '-' : '';
    const a = Math.abs(Math.round(min));
    return `${sign}${Math.floor(a / 60)}h${pad(a % 60)}`;
}
/** Minutes → heures décimales arrondies à 2 décimales (ex. 675 → 11.25). */
function toDecimalHours(min) {
    return Math.round((min / 60) * 100) / 100;
}
// ---------------------------------------------------------------------------
// Fuseau Europe/Paris (CET/CEST) — règles UE : heure d'été du dernier dimanche
// de mars 01:00 UTC au dernier dimanche d'octobre 01:00 UTC.
// ---------------------------------------------------------------------------
function lastSundayDayNumber(year, month) {
    const last = dayNumber(`${year}-${pad(month)}-${pad(daysInMonth(year, month))}`);
    return last - weekdayOf(last);
}
const dstCache = new Map();
/** Bornes de l'heure d'été d'une année, en minutes UTC depuis l'époque. */
function dstBounds(year) {
    let b = dstCache.get(year);
    if (!b) {
        b = [lastSundayDayNumber(year, 3) * MIN_PER_DAY + 60, lastSundayDayNumber(year, 10) * MIN_PER_DAY + 60];
        dstCache.set(year, b);
    }
    return b;
}
/** Décalage Europe/Paris (minutes) pour un instant UTC exprimé en minutes. */
function parisOffsetAtUtc(utcMin) {
    const year = new Date(utcMin * 60000).getUTCFullYear();
    const [s, e] = dstBounds(year);
    return utcMin >= s && utcMin < e ? 120 : 60;
}
/**
 * Heure murale locale (jour civil + minute du jour) → minute UTC.
 * Heure inexistante (saut de mars) : décalée d'une heure. Heure ambiguë (octobre) : 1re occurrence.
 */
function localToUtc(day, minuteOfDay, mode) {
    const local = day * MIN_PER_DAY + minuteOfDay;
    if (mode === 'wall-clock')
        return local;
    const tryCest = local - 120;
    if (parisOffsetAtUtc(tryCest) === 120)
        return tryCest;
    return local - 60;
}
/** Minute UTC → minute locale (même échelle que day*1440+minute). */
function utcToLocal(utcMin, mode) {
    return mode === 'wall-clock' ? utcMin : utcMin + parisOffsetAtUtc(utcMin);
}
const MINUTES_PER_DAY = MIN_PER_DAY;
const FR_WEEKDAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const FR_WEEKDAYS_SHORT = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];
const FR_MONTHS = [
    'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
    'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
];
function monthLabel(year, month) {
    const m = FR_MONTHS[month - 1];
    return `${m.charAt(0).toUpperCase()}${m.slice(1)} ${year}`;
}
/** 'YYYY-MM-DD' → 'JJ/MM/AAAA'. */
function formatDateFR(date) {
    const [y, m, d] = parseISODate(date);
    return `${pad(d)}/${pad(m)}/${y}`;
}


/**
 * Jours fériés français (article L3133-1 du Code du travail), calculés.
 * Les codes `vendredi-saint` et `saint-etienne` ne s'appliquent qu'en
 * Alsace-Moselle : ils sont proposés mais désactivés par défaut.
 */
const HOLIDAY_CODES = [
    'jour-de-l-an', 'lundi-de-paques', 'fete-du-travail', 'victoire-1945', 'ascension',
    'lundi-de-pentecote', 'fete-nationale', 'assomption', 'toussaint', 'armistice', 'noel',
    'vendredi-saint', 'saint-etienne',
];
const HOLIDAY_LABELS = {
    'jour-de-l-an': "Jour de l'an",
    'lundi-de-paques': 'Lundi de Pâques',
    'fete-du-travail': 'Fête du travail',
    'victoire-1945': 'Victoire 1945',
    ascension: 'Ascension',
    'lundi-de-pentecote': 'Lundi de Pentecôte',
    'fete-nationale': 'Fête nationale',
    assomption: 'Assomption',
    toussaint: 'Toussaint',
    armistice: 'Armistice 1918',
    noel: 'Noël',
    'vendredi-saint': 'Vendredi saint (Alsace-Moselle)',
    'saint-etienne': 'Saint-Étienne (Alsace-Moselle)',
};
const DEFAULT_HOLIDAYS = HOLIDAY_CODES.filter((c) => c !== 'vendredi-saint' && c !== 'saint-etienne');
/** Dimanche de Pâques (algorithme de Meeus/Jones/Butcher, calendrier grégorien). */
function easterSunday(year) {
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    return `${year}-${pad(month)}-${pad(day)}`;
}
function holidaysOfYear(year) {
    const easter = easterSunday(year);
    return [
        { code: 'jour-de-l-an', date: `${year}-01-01` },
        { code: 'vendredi-saint', date: addDays(easter, -2) },
        { code: 'lundi-de-paques', date: addDays(easter, 1) },
        { code: 'fete-du-travail', date: `${year}-05-01` },
        { code: 'victoire-1945', date: `${year}-05-08` },
        { code: 'ascension', date: addDays(easter, 39) },
        { code: 'lundi-de-pentecote', date: addDays(easter, 50) },
        { code: 'fete-nationale', date: `${year}-07-14` },
        { code: 'assomption', date: `${year}-08-15` },
        { code: 'toussaint', date: `${year}-11-01` },
        { code: 'armistice', date: `${year}-11-11` },
        { code: 'noel', date: `${year}-12-25` },
        { code: 'saint-etienne', date: `${year}-12-26` },
    ];
}
/** Ensemble des jours fériés retenus (numéros de jour) pour les années données. */
function holidaySet(years, enabled, extraDates) {
    const set = new Map();
    const on = new Set(enabled);
    for (const y of years) {
        for (const h of holidaysOfYear(y)) {
            if (on.has(h.code))
                set.set(dayNumber(h.date), HOLIDAY_LABELS[h.code]);
        }
    }
    for (const d of extraDates)
        set.set(dayNumber(d), 'Jour férié (ajouté)');
    return set;
}


/**
 * Paramètres initiaux du projet.
 *
 * ⚠️ Valeurs FOURNIES PAR LE CAHIER DES CHARGES : taux 12,31 €/h (profil administrateur),
 * majorations dimanche / férié / nuit à 200 %.
 *
 * ⚠️ HYPOTHÈSES (paramétrables, à confirmer avec l'agence d'intérim / l'entreprise utilisatrice) :
 *  - Plage de nuit 22:00 → 05:00 : règle indiquée par l'utilisateur (dimanche, férié et nuit payés double).
 *  - Heures supplémentaires : seuil 35 h/semaine, +25 % jusqu'à 43 h puis +50 % (taux
 *    supplétifs art. L3121-36). Un accord peut fixer d'autres taux (au moins 10 %).
 *  - Cumul des majorations : une heure de nuit un dimanche reçoit les deux majorations
 *    (bulletin d'octobre 2026 : heures du dimanche doublées + « Cpl Hrs de nuit »).
 *    Dimanche + férié le même jour : une seule majoration.
 *  - HS et majorations nuit/dimanche/férié : cumul additif.
 *  - IFM 10 % et ICCP 10 % (art. L1251-32 et L1251-19), ICCP calculée sur une assiette
 *    incluant l'IFM.
 *  - Cotisations salariales : 23 % du brut — VALEUR INDICATIVE à calibrer avec un bulletin réel
 *    (écran « Rapprochement »).
 */
function defaultPayParams(validFrom = '2000-01-01', hourlyRateCents = 1231) {
    return {
        validFrom,
        hourlyRateCents,
        premiums: {
            nightPct: 200,
            sundayPct: 200,
            holidayPct: 200,
            stacking: 'nightCumulative',
            priority: ['holiday', 'sunday', 'night'],
        },
        night: { start: '22:00', end: '05:00' },
        overtime: {
            enabled: true,
            weeklyThresholdHours: 35,
            tranches: [
                { upToHours: 43, ratePct: 125 },
                { upToHours: null, ratePct: 150 },
            ],
            stacking: 'additive',
        },
        interim: {
            ifmEnabled: true,
            ifmPct: 10,
            iccpEnabled: true,
            iccpPct: 10,
            iccpIncludesIfm: true,
        },
        net: { contributionsPct: 23, withholdingTaxPct: 0 },
        indemnities: [],
        timezoneMode: 'europe-paris',
        breakPlacement: 'midpoint',
        paidBreaksCountForOvertime: false,
        holidays: { enabled: [...DEFAULT_HOLIDAYS], extraDates: [] },
    };
}
/** Fusion profonde (utilisée pour appliquer des paramètres entreprise puis salarié). */
function mergeParams(base, override) {
    if (!override)
        return base;
    const out = structuredCloneSafe(base);
    for (const [k, v] of Object.entries(override)) {
        if (v === undefined)
            continue;
        if (v && typeof v === 'object' && !Array.isArray(v) && typeof out[k] === 'object' && !Array.isArray(out[k])) {
            out[k] = { ...out[k], ...v };
        }
        else {
            out[k] = v;
        }
    }
    return out;
}
function structuredCloneSafe(v) {
    return JSON.parse(JSON.stringify(v));
}
/**
 * Sélectionne les paramètres en vigueur à une date (versions triées ou non).
 * Garantit la non-rétroactivité : un changement daté du 1er mars n'affecte pas février.
 */
function resolveParams(versions, date) {
    if (versions.length === 0)
        return defaultPayParams();
    const sorted = [...versions].sort((a, b) => (a.validFrom < b.validFrom ? -1 : 1));
    let chosen = sorted[0];
    for (const v of sorted)
        if (v.validFrom <= date)
            chosen = v;
    return chosen;
}

/**
 * Moteur de calcul des heures.
 *
 * Principe : chaque poste est découpé minute par minute en temps UTC réel
 * (donc les changements d'heure sont gérés), puis chaque minute reçoit ses
 * attributs (nuit, dimanche, férié, pause, heure sup). Ce découpage rend
 * impossible le double comptage : une minute existe une seule fois, et une
 * minute déjà couverte par un autre poste du même salarié est ignorée.
 */



const F_NIGHT = 1;
const F_SUNDAY = 2;
const F_HOLIDAY = 4;
const F_SATURDAY = 128;
const F_UNPAID_BREAK = 8;
const F_PAID_BREAK = 16;
const F_OVERLAP = 32;
const F_NR_BREAK = 64; // pause retirée au taux normal (majorations conservées)
const F_PREMIUM = F_NIGHT | F_SUNDAY | F_HOLIDAY | F_SATURDAY;
function inNightWindow(minOfDay, startMin, endMin) {
    if (startMin === endMin)
        return false;
    if (startMin < endMin)
        return minOfDay >= startMin && minOfDay < endMin;
    return minOfDay >= startMin || minOfDay < endMin; // plage qui traverse minuit
}
/** Découpe un poste en minutes avec leurs attributs (hors heures sup). */
function expandShift(shift, params, holidays) {
    const mode = params.timezoneMode;
    const day = dayNumber(shift.date);
    const rawStart = parseHHMM(shift.start);
    // Début compté à l'heure pleine suivante (ex. 7h45 → 8h00), si l'option est active.
    const startLocal = params.startRoundUpToHour && rawStart % 60 ? Math.min(rawStart + (60 - (rawStart % 60)), MINUTES_PER_DAY) : rawStart;
    let endLocal = parseHHMM(shift.end);
    const observations = [];
    const endsNextDay = endLocal <= rawStart;
    if (endsNextDay)
        endLocal += MINUTES_PER_DAY;
    if (endLocal - startLocal === MINUTES_PER_DAY)
        observations.push('Poste de 24 h — à vérifier');
    const utcStart = localToUtc(day, startLocal, mode);
    const utcEnd = localToUtc(day + Math.floor(endLocal / MINUTES_PER_DAY), endLocal % MINUTES_PER_DAY, mode);
    const len = Math.max(0, utcEnd - utcStart);
    const flags = new Uint8Array(len);
    const nightStart = parseHHMM(params.night.start);
    const nightEnd = parseHHMM(params.night.end) % MINUTES_PER_DAY;
    for (let i = 0; i < len; i++) {
        const local = utcToLocal(utcStart + i, mode);
        const lday = Math.floor(local / MINUTES_PER_DAY);
        const lmin = local - lday * MINUTES_PER_DAY;
        let f = 0;
        if (inNightWindow(lmin, nightStart, nightEnd))
            f |= F_NIGHT;
        if (weekdayOf(lday) === 0)
            f |= F_SUNDAY;
        if (weekdayOf(lday) === 6 && (params.premiums.saturdayPct ?? 100) > 100)
            f |= F_SATURDAY;
        if (holidays.has(lday))
            f |= F_HOLIDAY;
        flags[i] = f;
    }
    // --- Pauses horodatées ---------------------------------------------------
    const durationOnly = [];
    for (const b of params.breaksPaid ? [] : shift.breaks ?? []) {
        const bit = b.paid ? F_PAID_BREAK : F_UNPAID_BREAK;
        if (b.start && b.end) {
            let bs = parseHHMM(b.start);
            if (bs < startLocal)
                bs += MINUTES_PER_DAY;
            let be = parseHHMM(b.end);
            while (be <= bs)
                be += MINUTES_PER_DAY;
            const ubs = localToUtc(day + Math.floor(bs / MINUTES_PER_DAY), bs % MINUTES_PER_DAY, mode) - utcStart;
            const ube = localToUtc(day + Math.floor(be / MINUTES_PER_DAY), be % MINUTES_PER_DAY, mode) - utcStart;
            if (ubs >= len || ube <= 0) {
                observations.push(`Pause ${b.start}–${b.end} hors du poste, ignorée`);
                continue;
            }
            for (let i = Math.max(0, ubs); i < Math.min(len, ube); i++) {
                if (!(flags[i] & (F_PAID_BREAK | F_UNPAID_BREAK)))
                    flags[i] |= bit;
            }
        }
        else if (b.durationMin && b.durationMin > 0) {
            durationOnly.push({ dur: Math.round(b.durationMin), paid: !!b.paid, normalRate: !b.paid && !!b.normalRate });
        }
    }
    // --- Pauses dont seule la durée est connue --------------------------------
    for (const b of durationOnly) {
        const bit = b.paid ? F_PAID_BREAK : b.normalRate ? F_UNPAID_BREAK | F_NR_BREAK : F_UNPAID_BREAK;
        let free = 0;
        for (let i = 0; i < len; i++)
            if (!(flags[i] & (F_PAID_BREAK | F_UNPAID_BREAK)))
                free++;
        let dur = b.dur;
        if (dur > free) {
            observations.push('Pause plus longue que le poste — limitée à la durée du poste');
            dur = free;
        }
        let anchor = 0;
        if (params.breakPlacement === 'midpoint')
            anchor = Math.floor((len - dur) / 2);
        else if (params.breakPlacement === 'end')
            anchor = len - dur;
        let placed = 0;
        // Pause « au taux normal » : placée d'abord sur des minutes sans majoration.
        const passes = b.normalRate ? [true, false] : [false];
        for (const normalOnly of passes) {
            for (let k = 0; k < len && placed < dur; k++) {
                const i = (anchor + k) % len;
                if (normalOnly && (flags[i] & F_PREMIUM))
                    continue;
                if (!(flags[i] & (F_PAID_BREAK | F_UNPAID_BREAK))) {
                    flags[i] |= bit;
                    placed++;
                }
            }
        }
    }
    return { shift, params, utcStart, flags, endsNextDay, observations };
}
function emptyTotals() {
    return {
        workedDays: 0, presenceMin: 0, breakMin: 0, paidMin: 0, normalMin: 0, nightMin: 0, sundayMin: 0,
        holidayMin: 0, saturdayMin: 0, premiumMin: 0, overtimeMin: 0, overtimeByTranche: [],
    };
}
function addTotals(acc, d) {
    acc.workedDays += 'workedDays' in d ? d.workedDays : d.paidMin > 0 ? 1 : 0;
    acc.presenceMin += d.presenceMin;
    acc.breakMin += d.breakMin;
    acc.paidMin += d.paidMin;
    acc.normalMin += d.normalMin;
    acc.nightMin += d.nightMin;
    acc.sundayMin += d.sundayMin;
    acc.holidayMin += d.holidayMin;
    acc.saturdayMin += d.saturdayMin ?? 0;
    acc.premiumMin += d.premiumMin;
    acc.overtimeMin += d.overtimeMin;
    d.overtimeByTranche.forEach((v, i) => { acc.overtimeByTranche[i] = (acc.overtimeByTranche[i] ?? 0) + v; });
    return acc;
}
function sumTotals(items) {
    return items.reduce((acc, d) => addTotals(acc, d), emptyTotals());
}
/** Multiplicateur (en %) de majoration pour une minute selon la règle de cumul. */
function premiumBreakdown(f, p) {
    const parts = { night: 0, sunday: 0, holiday: 0, saturday: 0 };
    const applicable = [];
    if (f & F_NIGHT)
        applicable.push(['night', p.premiums.nightPct]);
    if (f & F_SUNDAY)
        applicable.push(['sunday', p.premiums.sundayPct]);
    if (f & F_HOLIDAY)
        applicable.push(['holiday', p.premiums.holidayPct]);
    if (f & F_SATURDAY)
        applicable.push(['saturday', p.premiums.saturdayPct ?? 100]);
    if (applicable.length === 0)
        return { pct: 100, parts };
    if (p.premiums.stacking === 'nightCumulative') {
        let pct = 100;
        if (f & F_NIGHT) {
            parts.night = Math.max(0, p.premiums.nightPct - 100);
            pct += parts.night;
        }
        const day = applicable.filter((a) => a[0] !== 'night');
        if (day.length) {
            const best = day.reduce((a, b) => (b[1] > a[1] || (b[1] === a[1] && p.premiums.priority.indexOf(b[0]) < p.premiums.priority.indexOf(a[0])) ? b : a));
            parts[best[0]] = Math.max(0, best[1] - 100);
            pct += parts[best[0]];
        }
        return { pct, parts };
    }
    if (p.premiums.stacking === 'additive') {
        let pct = 100;
        for (const [k, r] of applicable) {
            const extra = Math.max(0, r - 100);
            parts[k] = extra;
            pct += extra;
        }
        return { pct, parts };
    }
    let winner;
    if (p.premiums.stacking === 'priority') {
        for (const k of p.premiums.priority) {
            const hit = applicable.find((a) => a[0] === k);
            if (hit) {
                winner = hit;
                break;
            }
        }
        winner ?? (winner = applicable[0]);
    }
    else {
        // 'max' : le taux le plus élevé ; à égalité, l'ordre de priorité départage
        for (const a of applicable) {
            if (!winner || a[1] > winner[1] ||
                (a[1] === winner[1] && p.premiums.priority.indexOf(a[0]) < p.premiums.priority.indexOf(winner[0]))) {
                winner = a;
            }
        }
    }
    const extra = Math.max(0, winner[1] - 100);
    parts[winner[0]] = extra;
    return { pct: 100 + extra, parts };
}
/**
 * Calcule toutes les journées. Les heures sup sont déterminées par semaine
 * civile (lundi → dimanche, selon la date de prise de poste), dans l'ordre
 * chronologique réel des minutes.
 */
function computeDays(shifts, opts) {
    const live = shifts.filter((s) => !s.deletedAt);
    if (live.length === 0)
        return [];
    const years = new Set();
    for (const s of live) {
        const y = +s.date.slice(0, 4);
        years.add(y);
        years.add(y + 1);
    }
    const holidayCache = new Map();
    const holidaysFor = (p) => {
        const key = JSON.stringify(p.holidays);
        let h = holidayCache.get(key);
        if (!h) {
            h = holidaySet([...years], p.holidays.enabled, p.holidays.extraDates);
            holidayCache.set(key, h);
        }
        return h;
    };
    const expanded = live
        .map((s) => { const p = resolveParams(opts.params, s.date); return expandShift(s, p, holidaysFor(p)); })
        .sort((a, b) => a.utcStart - b.utcStart || a.shift.id.localeCompare(b.shift.id));
    // Chevauchements entre postes : une minute n'est comptée qu'une fois.
    let coveredUntil = -Infinity;
    for (const e of expanded) {
        let overlap = 0;
        for (let i = 0; i < e.flags.length; i++) {
            if (e.utcStart + i < coveredUntil) {
                e.flags[i] |= F_OVERLAP;
                overlap++;
            }
        }
        if (overlap > 0)
            e.observations.push(`Chevauche un autre poste (${overlap} min non recomptées)`);
        coveredUntil = Math.max(coveredUntil, e.utcStart + e.flags.length);
    }
    // Compteur hebdomadaire pour les heures sup.
    const weekCounter = new Map();
    const results = [];
    for (const e of expanded) {
        const p = e.params;
        const weekKey = mondayOf(e.shift.date);
        const weekParams = resolveParams(opts.params, weekKey);
        const thresholdMin = weekParams.overtime.enabled ? Math.round(weekParams.overtime.weeklyThresholdHours * 60) : Infinity;
        const tranches = weekParams.overtime.tranches;
        let counter = weekCounter.get(weekKey) ?? 0;
        const r = {
            shiftId: e.shift.id, date: e.shift.date, weekday: weekdayOf(e.shift.date),
            start: e.shift.start, end: e.shift.end, endsNextDay: e.endsNextDay,
            presenceMin: 0, breakMin: 0, unpaidBreakMin: 0, paidMin: 0, normalMin: 0, nightMin: 0, sundayMin: 0,
            holidayMin: 0, saturdayMin: 0, premiumMin: 0, overtimeMin: 0, overtimeByTranche: tranches.map(() => 0),
            basePay: 0, premiumPay: { night: 0, sunday: 0, holiday: 0, saturday: 0 }, overtimePay: 0, overtimePayByTranche: tranches.map(() => 0),
            observations: [...e.observations],
        };
        // Accumulateurs entiers (minutes × %) : aucun cumul d'erreurs d'arrondi.
        let basePctMin = 0, nightPctMin = 0, sundayPctMin = 0, holidayPctMin = 0, saturdayPctMin = 0, otPctMin = 0;
        const otPctByTranche = tranches.map(() => 0);
        for (let i = 0; i < e.flags.length; i++) {
            const f = e.flags[i];
            if (f & F_OVERLAP)
                continue;
            r.presenceMin++;
            if (f & (F_PAID_BREAK | F_UNPAID_BREAK))
                r.breakMin++;
            if (f & F_UNPAID_BREAK) {
                r.unpaidBreakMin++;
                if (f & F_NR_BREAK && f & F_NIGHT) {
                    // Pause de nuit : elle enlève l'heure de base, mais la majoration de nuit reste due.
                    // (Un dimanche ou un férié, la pause n'est pas payée : constaté sur le bulletin d'octobre 2026.)
                    const { parts } = premiumBreakdown(F_NIGHT, p);
                    r.nightMin++;
                    nightPctMin += parts.night;
                    r.premiumMin++;
                }
                continue;
            }
            r.paidMin++;
            const { pct, parts } = premiumBreakdown(f, p);
            // En règle « taux le plus élevé », une heure n'est classée que dans la catégorie qui l'emporte
            // (ex. heure de nuit un dimanche : comptée en nuit, comme sur le relevé de l'agence).
            const exclusive = p.premiums.stacking === 'max' || p.premiums.stacking === 'priority';
            const won = (k) => !exclusive || parts[k] > 0 || !Object.values(parts).some((v) => v > 0);
            if (f & F_NIGHT && won('night'))
                r.nightMin++;
            if (f & F_SUNDAY && won('sunday'))
                r.sundayMin++;
            if (f & F_HOLIDAY && won('holiday'))
                r.holidayMin++;
            if (f & F_SATURDAY && won('saturday'))
                r.saturdayMin++;
            const countsForOT = !(f & F_PAID_BREAK) || weekParams.paidBreaksCountForOvertime;
            let otTranche = -1;
            if (countsForOT) {
                counter++;
                if (counter > thresholdMin) {
                    otTranche = tranches.findIndex((t) => t.upToHours === null || counter <= t.upToHours * 60);
                    if (otTranche === -1)
                        otTranche = tranches.length - 1;
                }
            }
            basePctMin += 100;
            saturdayPctMin += parts.saturday;
            nightPctMin += parts.night;
            sundayPctMin += parts.sunday;
            holidayPctMin += parts.holiday;
            if (otTranche >= 0) {
                r.overtimeMin++;
                r.overtimeByTranche[otTranche]++;
                const t = tranches[otTranche].ratePct;
                const otExtra = weekParams.overtime.stacking === 'additive' ? Math.max(0, t - 100) : Math.max(0, t - pct);
                otPctMin += otExtra;
                otPctByTranche[otTranche] += otExtra;
            }
            if (pct > 100 || otTranche >= 0)
                r.premiumMin++;
        }
        r.normalMin = r.paidMin - r.premiumMin;
        const k = p.hourlyRateCents / 6000; // centimes par (minute × %)
        r.basePay = basePctMin * k;
        r.premiumPay = { night: nightPctMin * k, sunday: sundayPctMin * k, holiday: holidayPctMin * k, saturday: saturdayPctMin * k };
        r.overtimePay = otPctMin * k;
        r.overtimePayByTranche = otPctByTranche.map((x) => x * k);
        weekCounter.set(weekKey, counter);
        results.push(r);
    }
    return results.sort((a, b) => (a.date === b.date ? a.start.localeCompare(b.start) : a.date < b.date ? -1 : 1));
}
/** Regroupe des journées en semaines civiles (lundi → dimanche). */
function groupWeeks(days, params) {
    const map = new Map();
    for (const d of days) {
        const k = mondayOf(d.date);
        if (!map.has(k))
            map.set(k, []);
        map.get(k).push(d);
    }
    return [...map.keys()].sort().map((weekStart) => {
        const wd = map.get(weekStart);
        const p = resolveParams(params, weekStart);
        return {
            ...sumTotals(wd),
            weekStart,
            weekEnd: addDays(weekStart, 6),
            thresholdMin: p.overtime.enabled ? Math.round(p.overtime.weeklyThresholdHours * 60) : null,
            days: wd,
        };
    });
}
function inMonth(date, year, month) {
    return date.startsWith(`${year}-${month < 10 ? '0' : ''}${month}-`);
}

/**
 * Moteur de calcul de la rémunération (estimation brute et nette).
 * Toutes les règles sont lues dans PayParams : aucun taux n'est codé ailleurs.
 */



function euros(cents) {
    const v = (Math.round(cents) / 100).toFixed(2).replace('.', ',');
    return `${v.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} €`;
}
const r = Math.round;
function computePay(days, totals, p) {
    const lines = [];
    const assumptions = [];
    const sum = (f) => days.reduce((a, d) => a + f(d), 0);
    const baseCents = r(sum((d) => d.basePay));
    const nightCents = r(sum((d) => d.premiumPay.night));
    const sundayCents = r(sum((d) => d.premiumPay.sunday));
    const holidayCents = r(sum((d) => d.premiumPay.holiday));
    const saturdayCents = r(sum((d) => d.premiumPay.saturday ?? 0));
    const trancheCents = p.overtime.tranches.map((_, i) => r(sum((d) => d.overtimePayByTranche?.[i] ?? 0)));
    const overtimeCents = trancheCents.reduce((a, b) => a + b, 0);
    const premiumsCents = nightCents + sundayCents + holidayCents + saturdayCents;
    lines.push({ code: 'BASE', label: 'Salaire de base', base: `${String(toDecimalHours(totals.paidMin)).replace(".", ",")} h × ${euros(p.hourlyRateCents)}`, amountCents: baseCents });
    if (nightCents)
        lines.push({ code: 'MAJ_NUIT', label: `Majoration nuit (${p.premiums.nightPct} %)`, base: formatDuration(totals.nightMin), amountCents: nightCents });
    if (sundayCents)
        lines.push({ code: 'MAJ_DIM', label: `Majoration dimanche (${p.premiums.sundayPct} %)`, base: formatDuration(totals.sundayMin), amountCents: sundayCents });
    if (holidayCents)
        lines.push({ code: 'MAJ_FERIE', label: `Majoration jour férié (${p.premiums.holidayPct} %)`, base: formatDuration(totals.holidayMin), amountCents: holidayCents });
    if (saturdayCents)
        lines.push({ code: 'MAJ_SAM', label: `Majoration samedi (${p.premiums.saturdayPct} %)`, base: formatDuration(totals.saturdayMin), amountCents: saturdayCents });
    // Une ligne par tranche d'heures supplémentaires (ex. +25 % de la 36e à la 43e heure, +50 % dès la 44e).
    let fromH = p.overtime.weeklyThresholdHours;
    p.overtime.tranches.forEach((t, i) => {
        const label = t.upToHours === null
            ? `Heures sup +${t.ratePct - 100} % (à partir de la ${Math.floor(fromH) + 1}e heure)`
            : `Heures sup +${t.ratePct - 100} % (de la ${Math.floor(fromH) + 1}e à la ${t.upToHours}e heure)`;
        if (trancheCents[i])
            lines.push({ code: `HS${i + 1}`, label, base: formatDuration(totals.overtimeByTranche[i] ?? 0), amountCents: trancheCents[i] });
        if (t.upToHours !== null)
            fromH = t.upToHours;
    });
    // Indemnités / primes paramétrées
    let indemnitiesSubjectCents = 0;
    let indemnitiesNotSubjectCents = 0;
    let indemnitiesInBase = 0;
    for (const ind of p.indemnities) {
        const qty = ind.per === 'workedDay' ? totals.workedDays : ind.per === 'paidHour' ? totals.paidMin / 60 : 1;
        const amount = r(ind.amountCents * qty);
        if (!amount)
            continue;
        lines.push({ code: `IND_${ind.id}`, label: ind.label + (ind.subjectToContributions ? '' : ' (non soumise)'), base: ind.per === 'month' ? undefined : `${Math.round(qty * 100) / 100} × ${euros(ind.amountCents)}`, amountCents: amount });
        if (ind.subjectToContributions)
            indemnitiesSubjectCents += amount;
        else
            indemnitiesNotSubjectCents += amount;
        if (ind.inIndemnityBase)
            indemnitiesInBase += amount;
    }
    // IFM / ICCP — chaque montant n'est compté qu'une fois dans le brut.
    const remunerationBase = baseCents + premiumsCents + overtimeCents + indemnitiesInBase;
    const ifmCents = p.interim.ifmEnabled ? r((remunerationBase * p.interim.ifmPct) / 100) : 0;
    if (ifmCents)
        lines.push({ code: 'IFM', label: `IFM (${p.interim.ifmPct} %)`, base: euros(remunerationBase), amountCents: ifmCents });
    const iccpBase = remunerationBase + (p.interim.iccpIncludesIfm ? ifmCents : 0);
    const iccpCents = p.interim.iccpEnabled ? r((iccpBase * p.interim.iccpPct) / 100) : 0;
    if (iccpCents)
        lines.push({ code: 'ICCP', label: `ICCP (${p.interim.iccpPct} %)`, base: euros(iccpBase), amountCents: iccpCents });
    const grossCents = baseCents + premiumsCents + overtimeCents + indemnitiesSubjectCents + ifmCents + iccpCents;
    const contributionsCents = r((grossCents * p.net.contributionsPct) / 100);
    const netBeforeTaxCents = grossCents - contributionsCents + indemnitiesNotSubjectCents;
    const withholdingCents = r(((grossCents - contributionsCents) * p.net.withholdingTaxPct) / 100);
    const netAfterTaxCents = netBeforeTaxCents - withholdingCents;
    assumptions.push(`Taux horaire brut : ${euros(p.hourlyRateCents)} (paramètres en vigueur au ${p.validFrom}).`);
    assumptions.push(`Nuit : ${p.night.start} → ${p.night.end}. Majorations : nuit ${p.premiums.nightPct} %, dimanche ${p.premiums.sundayPct} %, férié ${p.premiums.holidayPct} %.`);
    assumptions.push(p.premiums.stacking === 'max' ? 'Cumul des majorations : seul le taux le plus élevé s\'applique (pas de cumul).'
        : p.premiums.stacking === 'additive' ? 'Cumul des majorations : les suppléments s\'additionnent.'
            : `Cumul des majorations : priorité ${p.premiums.priority.join(' > ')}.`);
    assumptions.push(p.overtime.enabled
        ? `Heures sup au-delà de ${p.overtime.weeklyThresholdHours} h par semaine civile : ${p.overtime.tranches.map((t) => `${t.ratePct} %${t.upToHours ? ` jusqu'à ${t.upToHours} h` : ' au-delà'}`).join(', ')} (cumul ${p.overtime.stacking === 'additive' ? 'additif' : 'au taux le plus élevé'} avec les autres majorations).`
        : 'Heures supplémentaires : désactivées pour ce profil.');
    assumptions.push(`IFM ${p.interim.ifmEnabled ? `${p.interim.ifmPct} %` : 'désactivée'} ; ICCP ${p.interim.iccpEnabled ? `${p.interim.iccpPct} %${p.interim.iccpIncludesIfm ? ' (assiette incluant l\'IFM)' : ''}` : 'désactivée'}. Montants estimés comme acquis sur le mois ; l'agence peut les verser en fin de mission.`);
    assumptions.push(`Cotisations salariales estimées à ${p.net.contributionsPct} % du brut${p.net.withholdingTaxPct ? `, prélèvement à la source ${p.net.withholdingTaxPct} %` : ''}. Le net est une ESTIMATION, pas un montant garanti.`);
    assumptions.push(`Pauses dont seule la durée est connue : placées ${p.breakPlacement === 'midpoint' ? 'au milieu du poste' : p.breakPlacement === 'start' ? 'en début de poste' : 'en fin de poste'}.`);
    return {
        lines, baseCents, premiumsCents, overtimeCents, indemnitiesSubjectCents, ifmCents, iccpCents, grossCents,
        contributionsCents, indemnitiesNotSubjectCents, netBeforeTaxCents, withholdingCents, netAfterTaxCents, assumptions,
    };
}
/**
 * Calcul complet d'un mois. Les semaines à cheval sur deux mois sont calculées
 * en entier (pour un seuil d'heures sup correct) puis seules les journées du
 * mois sont retenues.
 */
function computeMonth(shifts, params, year, month, opts = {}) {
    const first = `${year}-${pad(month)}-01`;
    const last = `${year}-${pad(month)}-${pad(daysInMonth(year, month))}`;
    const from = mondayOf(first);
    const to = addDays(mondayOf(last), 6);
    const relevant = shifts.filter((s) => s.date >= from && s.date <= to);
    const allDays = computeDays(relevant, { params });
    const days = allDays.filter((d) => inMonth(d.date, year, month));
    const totals = sumTotals(days);
    const p = resolveParams(params, last);
    let pay = computePay(days, totals, p);
    // Moteur détaillé (interrupteur « moteur_detaille ») : ne modifie AUCUNE donnée enregistrée, seulement le calcul affiché.
    if (opts.detail) {
        const firstWorked = days.filter((d) => d.paidMin > 0).map((d) => d.date).sort()[0] || null;
        pay = applyDetailedPayroll(pay, days, totals, p, { year, month, firstWorked, adjust: opts.adjust || null });
    }
    return { year, month, totals, days, weeks: groupWeeks(days, params), pay, paramsUsed: p };
}

/* =====================================================================
 * MOTEUR DE PAIE DÉTAILLÉ (mission finale, décembre 2026)
 * Cotisations calculées ligne par ligne sur leurs assiettes réelles, au lieu d'un taux global.
 * Barèmes datés, par agence, avec source et niveau de fiabilité. Ajouter une agence = ajouter un barème.
 * ===================================================================== */
/** Plafond mensuel de la Sécurité sociale (arrêtés annuels). 2025 : arrêté du 19/12/2024 ; 2026 : arrêté du 22/12/2025 (JO 23/12/2025) ;
 *  2027 : arrêté du 18/11/2026 (JO 28/11/2026), vérifié le 22/12/2026. */
const PMSS = [['2025-01-01', 392500], ['2026-01-01', 400500], ['2027-01-01', 407500]];
function pmssCents(dateStr) { let v = null; for (const [d, c] of PMSS) if (dateStr >= d) v = c; return v; }
/**
 * Barèmes. Chaque ligne : id, libellé, assiette, taux salarial (%), source, fiabilité.
 * Assiettes : brut | plafonnee (brut dans la limite du plafond) | heuresHorsHS (€ par heure hors heures sup)
 *             | csg (98,25 % du brut hors HS + parts patronales prévoyance/santé) | csgHS (98,25 % des HS) | hs (réduction).
 */
const BAREMES = {
    accesud: [{
        id: 'accesud-2026', du: '2025-01-01', au: '2027-12-31', niveau: 'calibree',
        nom: 'Accesud : barème lu sur le bulletin d\'octobre 2026',
        sources: ['bulletin Accesud du 14/10 au 31/10/2026 (détail ligne par ligne)', 'bulletin Accesud de novembre 2026 (totaux)'],
        // Heures du samedi = « Hrs Sup 150 % » sur le bulletin (27 h en octobre 2026) ; taux majoré arrondi au centime (18,47 €).
        hs: { categories: ['saturday', 'overtime'], tauxArrondi: true },
        prevoyancePatronalePct: 0.6527, // non imprimé : 9,20 € / 1 409,63 € (octobre 2026) ; confirmé par la base CSG 909,36 €
        lignes: [
            { id: 'prevoyance', libelle: 'Complémentaire incapacité, invalidité, décès', assiette: 'brut', taux: 0.567, fiab: 'bulletin' },
            { id: 'sante', libelle: 'Complémentaire santé', assiette: 'heuresHorsHS', centsParHeure: 8.75, fiab: 'bulletin', note: 'taux imprimé arrondi (0,087) ; valeur exacte déduite du bulletin d\'octobre 2026' },
            { id: 'vieillesse_plaf', libelle: 'Retraite : sécurité sociale plafonnée', assiette: 'plafonnee', taux: 6.9, fiab: 'bulletin' },
            { id: 'vieillesse_deplaf', libelle: 'Retraite : sécurité sociale déplafonnée', assiette: 'brut', taux: 0.4, fiab: 'bulletin' },
            { id: 'compl_t1', libelle: 'Retraite complémentaire tranche 1', assiette: 'plafonnee', taux: 4.01, composantes: [3.15, 0.86], fiab: 'bulletin', note: 'AGIRC-ARRCO 3,15 % + CEG 0,86 %, arrondies séparément' },
            { id: 'csg_ded', libelle: 'CSG déductible de l\'impôt sur le revenu', assiette: 'csg', taux: 6.8, fiab: 'bulletin' },
            { id: 'csg_nd', libelle: 'CSG/CRDS non déductible de l\'impôt sur le revenu', assiette: 'csg', taux: 2.9, fiab: 'bulletin' },
            { id: 'csg_hs', libelle: 'CSG/CRDS sur heures supplémentaires (non déductible)', assiette: 'csgHS', taux: 9.7, fiab: 'bulletin' },
            { id: 'exo_hs', libelle: 'Exonération URSSAF des heures supplémentaires', assiette: 'hs', taux: 11.31, reduction: true, fiab: 'bulletin' },
        ],
    }],
    // Adecco, Manpower, autres : AUCUN bulletin disponible. Seuls les taux légaux nationaux visibles sur le bulletin 2026
    // sont repris ; la prévoyance et la complémentaire santé propres à l'agence sont inconnues et NE SONT PAS comptées.
    commun: [{
        id: 'commun-2026', du: '2025-01-01', au: '2027-12-31', niveau: 'initiale',
        nom: 'Modèle commun provisoire (aucun bulletin de cette agence)',
        sources: ['taux légaux lus sur un bulletin 2026 (retraite, CSG/CRDS, exonération des heures sup)'],
        hs: { categories: ['overtime'], tauxArrondi: false },
        prevoyancePatronalePct: 0,
        lignes: [
            { id: 'vieillesse_plaf', libelle: 'Retraite : sécurité sociale plafonnée', assiette: 'plafonnee', taux: 6.9, fiab: 'legal' },
            { id: 'vieillesse_deplaf', libelle: 'Retraite : sécurité sociale déplafonnée', assiette: 'brut', taux: 0.4, fiab: 'legal' },
            { id: 'compl_t1', libelle: 'Retraite complémentaire tranche 1', assiette: 'plafonnee', taux: 4.01, composantes: [3.15, 0.86], fiab: 'legal' },
            { id: 'csg_ded', libelle: 'CSG déductible de l\'impôt sur le revenu', assiette: 'csg', taux: 6.8, fiab: 'legal' },
            { id: 'csg_nd', libelle: 'CSG/CRDS non déductible de l\'impôt sur le revenu', assiette: 'csg', taux: 2.9, fiab: 'legal' },
            { id: 'csg_hs', libelle: 'CSG/CRDS sur heures supplémentaires (non déductible)', assiette: 'csgHS', taux: 9.7, fiab: 'legal' },
            { id: 'exo_hs', libelle: 'Exonération URSSAF des heures supplémentaires', assiette: 'hs', taux: 11.31, reduction: true, fiab: 'legal' },
        ],
        manque: 'Prévoyance et complémentaire santé de l\'agence inconnues, non comptées (chez Accesud : environ 1 % du brut). Le net peut être un peu surestimé.',
    }],
};
function pickBareme(agency, dateStr) {
    const list = BAREMES[agency] || BAREMES.commun;
    return list.find((b) => dateStr >= b.du && dateStr <= b.au) || null;
}
const NIVEAUX = { initiale: 'Estimation initiale', calibree: 'Estimation calibrée', verifiee: 'Estimation vérifiée' };

/* =====================================================================
 * RÉFÉRENTIEL DES RÈGLES DE PAIE (SENTINEL 2.0, lot D)
 * Une ligne par règle : agence, règle, valeur, assiette, date d'entrée en vigueur, source, statut, date de dernière vérification.
 * Statuts : confirmee  = lue sur un document réel (bulletin, relevé, texte officiel) ET recalculée au centime ;
 *           deduite    = obtenue par calcul à partir de montants d'un document, ou taux légal appliqué sans bulletin de l'agence ;
 *           provisoire = valeur d'attente (minimum légal ou reprise d'une autre agence), en attendant un justificatif ;
 *           inconnue   = aucune information : la règle n'est PAS comptée.
 * Ce référentiel DÉCRIT les règles utilisées ; il ne modifie aucun calcul. referentielEcarts() vérifie qu'il correspond
 * exactement aux valeurs du moteur (tests/referentiel-paie.mjs) : une règle ne peut pas changer sans que ce tableau change.
 * ===================================================================== */
const STATUTS_REGLE = { confirmee: 'Confirmée', deduite: 'Déduite', provisoire: 'Provisoire', inconnue: 'Inconnue' };
const SRC_OCT = 'bulletin Accesud du 14/10 au 31/10/2026 (détail ligne par ligne)';
const REFERENTIEL_PAIE = [
    // --- Plafond de la Sécurité sociale (tous) ---
    { id: 'pmss-2025', agence: 'toutes', regle: 'Plafond mensuel de la Sécurité sociale', valeur: 392500, unite: 'centimes', assiette: '—', du: '2025-01-01', source: 'arrêté du 19/12/2024', statut: 'confirmee', verifieLe: '2026-12-15' },
    { id: 'pmss-2026', agence: 'toutes', regle: 'Plafond mensuel de la Sécurité sociale', valeur: 400500, unite: 'centimes', assiette: '—', du: '2026-01-01', source: 'arrêté du 22/12/2025 (JO 23/12/2025) ; plafond proratisé du bulletin d\'octobre 2026 retrouvé au centime', statut: 'confirmee', verifieLe: '2026-12-15' },
    { id: 'pmss-2027', agence: 'toutes', regle: 'Plafond mensuel de la Sécurité sociale', valeur: 407500, unite: 'centimes', assiette: '—', du: '2027-01-01', source: 'arrêté du 18/11/2026 (JO 28/11/2026)', statut: 'confirmee', verifieLe: '2026-12-22' },
    // --- Accesud : cotisations salariales (barème accesud-2026) ---
    { id: 'accesud:prevoyance', agence: 'accesud', regle: 'Complémentaire incapacité, invalidité, décès', valeur: 0.567, unite: '%', assiette: 'brut', du: '2026-10-14', source: SRC_OCT, statut: 'confirmee', verifieLe: '2026-12-15' },
    { id: 'accesud:sante', agence: 'accesud', regle: 'Complémentaire santé', valeur: 8.75, unite: 'centimes par heure', assiette: 'heures hors heures sup', du: '2026-10-14', source: SRC_OCT + ' : montant ÷ heures (taux imprimé arrondi 0,087)', statut: 'deduite', verifieLe: '2026-12-15' },
    { id: 'accesud:vieillesse_plaf', agence: 'accesud', regle: 'Retraite : sécurité sociale plafonnée', valeur: 6.9, unite: '%', assiette: 'brut plafonné', du: '2026-10-14', source: SRC_OCT, statut: 'confirmee', verifieLe: '2026-12-15' },
    { id: 'accesud:vieillesse_deplaf', agence: 'accesud', regle: 'Retraite : sécurité sociale déplafonnée', valeur: 0.4, unite: '%', assiette: 'brut', du: '2026-10-14', source: SRC_OCT, statut: 'confirmee', verifieLe: '2026-12-15' },
    { id: 'accesud:compl_t1', agence: 'accesud', regle: 'Retraite complémentaire tranche 1 (3,15 % + 0,86 %)', valeur: 4.01, unite: '%', assiette: 'brut plafonné', du: '2026-10-14', source: SRC_OCT, statut: 'confirmee', verifieLe: '2026-12-15' },
    { id: 'accesud:csg_ded', agence: 'accesud', regle: 'CSG déductible', valeur: 6.8, unite: '%', assiette: '98,25 % du brut hors HS + parts patronales prévoyance et santé', du: '2026-10-14', source: SRC_OCT, statut: 'confirmee', verifieLe: '2026-12-15' },
    { id: 'accesud:csg_nd', agence: 'accesud', regle: 'CSG/CRDS non déductible', valeur: 2.9, unite: '%', assiette: 'idem CSG déductible', du: '2026-10-14', source: SRC_OCT, statut: 'confirmee', verifieLe: '2026-12-15' },
    { id: 'accesud:csg_hs', agence: 'accesud', regle: 'CSG/CRDS sur heures supplémentaires', valeur: 9.7, unite: '%', assiette: '98,25 % des heures sup', du: '2026-10-14', source: SRC_OCT, statut: 'confirmee', verifieLe: '2026-12-15' },
    { id: 'accesud:exo_hs', agence: 'accesud', regle: 'Exonération des heures supplémentaires', valeur: 11.31, unite: '%', assiette: 'heures sup (réduction)', du: '2026-10-14', source: SRC_OCT, statut: 'confirmee', verifieLe: '2026-12-15' },
    { id: 'accesud:prevoyance_patronale', agence: 'accesud', regle: 'Part patronale prévoyance (entre dans l\'assiette CSG)', valeur: 0.6527, unite: '%', assiette: 'brut', du: '2026-10-14', source: SRC_OCT + ' : 9,20 € ÷ 1 409,63 €, confirmé par la base CSG', statut: 'deduite', verifieLe: '2026-12-15' },
    // --- Commun (Adecco, Manpower, autres) : aucun bulletin de ces agences ---
    ...[['vieillesse_plaf', 'Retraite : sécurité sociale plafonnée', 6.9, 'brut plafonné'], ['vieillesse_deplaf', 'Retraite : sécurité sociale déplafonnée', 0.4, 'brut'],
        ['compl_t1', 'Retraite complémentaire tranche 1', 4.01, 'brut plafonné'], ['csg_ded', 'CSG déductible', 6.8, 'assiette CSG'], ['csg_nd', 'CSG/CRDS non déductible', 2.9, 'assiette CSG'],
        ['csg_hs', 'CSG/CRDS sur heures supplémentaires', 9.7, '98,25 % des heures sup'], ['exo_hs', 'Exonération des heures supplémentaires', 11.31, 'heures sup (réduction)']]
        .map(([k, regle, valeur, assiette]) => ({ id: 'commun:' + k, agence: 'commun', regle, valeur, unite: '%', assiette, du: '2025-01-01', source: 'taux légal national lu sur un bulletin Accesud 2026 (aucun bulletin de l\'agence)', statut: 'deduite', verifieLe: '2026-12-15' })),
    { id: 'commun:prevoyance', agence: 'commun', regle: 'Prévoyance de l\'agence', valeur: null, unite: '%', assiette: 'brut', du: null, source: 'aucun document', statut: 'inconnue', verifieLe: null },
    { id: 'commun:sante', agence: 'commun', regle: 'Complémentaire santé de l\'agence', valeur: null, unite: '—', assiette: '—', du: null, source: 'aucun document', statut: 'inconnue', verifieLe: null },
];
/** Contrôle : chaque ligne des barèmes et du plafond doit avoir sa ligne au référentiel, avec la même valeur. Renvoie la liste des écarts. */
function referentielEcarts() {
    const ecarts = []; const R = Object.fromEntries(REFERENTIEL_PAIE.map((r) => [r.id, r]));
    for (const r of REFERENTIEL_PAIE) {
        if (!STATUTS_REGLE[r.statut]) ecarts.push(r.id + ' : statut inconnu');
        if (r.statut !== 'inconnue' && (r.valeur == null || !r.source || !r.verifieLe || !r.du)) ecarts.push(r.id + ' : valeur, source, date d\'effet ou date de vérification manquante');
    }
    for (const [d, c] of PMSS) { const r = R['pmss-' + d.slice(0, 4)]; if (!r || r.valeur !== c || r.du !== d) ecarts.push('plafond ' + d + ' absent ou différent'); }
    for (const [agence, list] of Object.entries(BAREMES)) for (const b of list) {
        for (const l of b.lignes) { const r = R[agence + ':' + l.id]; const v = l.centsParHeure ?? l.taux; if (!r || r.valeur !== v) ecarts.push(agence + ':' + l.id + ' absent ou différent'); }
        if (b.prevoyancePatronalePct) { const r = R[agence + ':prevoyance_patronale']; if (!r || r.valeur !== b.prevoyancePatronalePct) ecarts.push(agence + ':prevoyance_patronale absent ou différent'); }
        // Un barème « calibré » ou « vérifié » ne peut contenir que des règles confirmées ou déduites.
        if (b.niveau !== 'initiale' && REFERENTIEL_PAIE.some((r) => r.agence === agence && ['provisoire', 'inconnue'].includes(r.statut))) ecarts.push(b.id + ' : niveau « ' + b.niveau + ' » avec une règle provisoire ou inconnue');
    }
    return ecarts;
}

function applyDetailedPayroll(pay, days, totals, p, ctx) {
    const last = `${ctx.year}-${pad(ctx.month)}-${pad(daysInMonth(ctx.year, ctx.month))}`;
    const b = pickBareme(p.agency, last);
    if (!b) return { ...pay, detail: { indisponible: 'Aucun barème détaillé pour cette période : calcul au taux global.' } };
    const incertitudes = [];
    const rate = p.hourlyRateCents;
    const satH = (totals.saturdayMin || 0) / 60;
    const satPct = p.premiums.saturdayPct ?? 100;
    let lines = pay.lines.map((l) => ({ ...l }));
    let gross = pay.grossCents;
    // 1. Taux majoré arrondi au centime, comme sur le bulletin (18,47 € au lieu de 18,465 €).
    if (b.hs.tauxArrondi && satH > 0 && satPct > 100) {
        const majore = r((rate * satPct) / 100);
        const sat = r(satH * (majore - rate));
        const li = lines.find((l) => l.code === 'MAJ_SAM');
        if (li) { gross += sat - li.amountCents; li.amountCents = sat; li.base = `${li.base} · taux ${euros(majore)} / h`; }
    }
    // 2. Heures supplémentaires au sens du bulletin (montant brut total de ces heures).
    let hsCents = 0, hsMin = 0;
    if (b.hs.categories.includes('saturday') && satPct > 100) { hsCents += r(satH * r((rate * satPct) / 100)); hsMin += totals.saturdayMin || 0; }
    if (b.hs.categories.includes('overtime') && totals.overtimeMin) { hsCents += r((totals.overtimeMin / 60) * rate) + pay.overtimeCents; hsMin += totals.overtimeMin; }
    hsCents = Math.min(hsCents, gross);
    // 3. Plafond de la sécurité sociale, au prorata des jours calendaires depuis le premier jour travaillé du mois.
    const pmss = pmssCents(last); const dim = daysInMonth(ctx.year, ctx.month);
    const startDay = ctx.firstWorked ? Number(ctx.firstWorked.slice(8, 10)) : 1;
    const plafond = r((pmss * (dim - startDay + 1)) / dim);
    if (gross > plafond) incertitudes.push('Brut au-dessus du plafond de la sécurité sociale : cotisations de tranche 2 non estimées (aucun bulletin disponible dans ce cas).');
    if (startDay > 1) incertitudes.push(`Plafond calculé au prorata à partir du ${startDay} (premier jour travaillé du mois) : l'agence le calcule à partir du début du contrat.`);
    if (ctx.year !== 2026) incertitudes.push(`Taux lus sur un bulletin 2026 appliqués en ${ctx.year} : non vérifiés sur un bulletin détaillé de ${ctx.year}.`);
    // 4. Lignes de cotisations.
    const heuresHorsHS = Math.max(0, (totals.paidMin - hsMin) / 60);
    const out = []; let santeCents = 0;
    const amt = (base, taux) => r((base * taux) / 100);
    for (const ln of b.lignes.filter((x) => x.assiette !== 'csg' && x.assiette !== 'csgHS' && x.assiette !== 'hs')) {
        let base, montant;
        if (ln.assiette === 'brut') { base = gross; montant = amt(base, ln.taux); }
        else if (ln.assiette === 'plafonnee') { base = Math.min(gross, plafond); montant = ln.composantes ? ln.composantes.reduce((a, t) => a + amt(base, t), 0) : amt(base, ln.taux); }
        else if (ln.assiette === 'heuresHorsHS') { base = heuresHorsHS; montant = r(heuresHorsHS * ln.centsParHeure); santeCents = montant; }
        out.push({ id: ln.id, libelle: ln.libelle, base, unite: ln.assiette === 'heuresHorsHS' ? 'h' : '€', taux: ln.taux ?? ln.centsParHeure / 100, montantCents: -montant, fiab: ln.fiab, note: ln.note });
    }
    const csgBase = r(0.9825 * (gross - hsCents)) + r((gross * b.prevoyancePatronalePct) / 100) + santeCents;
    const csgHSBase = 0.9825 * hsCents; // garde les millièmes, comme le bulletin (489,963)
    for (const ln of b.lignes.filter((x) => ['csg', 'csgHS', 'hs'].includes(x.assiette))) {
        const base = ln.assiette === 'csg' ? csgBase : ln.assiette === 'csgHS' ? csgHSBase : hsCents;
        if (!base) continue;
        const m = amt(base, ln.taux);
        out.push({ id: ln.id, libelle: ln.libelle, base, unite: '€', taux: ln.taux, montantCents: ln.reduction ? m : -m, fiab: ln.fiab });
    }
    const contributionsCents = -out.reduce((a, l) => a + l.montantCents, 0);
    const exonerationCents = out.filter((l) => l.id === 'exo_hs').reduce((a, l) => a + l.montantCents, 0);
    const netBeforeTaxCents = gross - contributionsCents + pay.indemnitiesNotSubjectCents;
    const withholdingCents = r(((gross - contributionsCents) * p.net.withholdingTaxPct) / 100);
    const netAfterTaxCents = netBeforeTaxCents - withholdingCents;
    const acompteCents = Math.max(0, ctx.adjust?.acompteCents || 0), retenuesCents = Math.max(0, ctx.adjust?.retenuesCents || 0);
    const netAPayerCents = netAfterTaxCents - acompteCents - retenuesCents;
    if (b.manque) incertitudes.push(b.manque);
    const assumptions = pay.assumptions.filter((a) => !/^Cotisations salariales estimées/.test(a)).concat(
        `Cotisations calculées ligne par ligne (${b.nom}). ${NIVEAUX[b.niveau]}. Le net reste une ESTIMATION, pas un montant garanti.`);
    return {
        ...pay, lines, grossCents: gross, contributionsCents, netBeforeTaxCents, withholdingCents, netAfterTaxCents, assumptions,
        detail: { bareme: b.id, nom: b.nom, niveau: b.niveau, niveauLibelle: NIVEAUX[b.niveau], sources: b.sources, plafondCents: plafond, hsCents,
            heuresHorsHS, lignes: out, exonerationCents, acompteCents, retenuesCents, netAPayerCents, incertitudes },
    };
}
/** Taux de cotisations déduit d'un bulletin réel (brut et net avant impôt). */
function calibrateContributionsPct(grossCents, netBeforeTaxCents, notSubjectCents = 0) {
    if (grossCents <= 0 || netBeforeTaxCents <= 0)
        return null;
    const pct = ((grossCents - (netBeforeTaxCents - notSubjectCents)) / grossCents) * 100;
    if (pct < 0 || pct > 60)
        return null;
    return Math.round(pct * 100) / 100;
}
/** Compare l'estimation du mois avec un bulletin. Tolérance : 1 % ou 0,25 h. */
function reconcile(month, slip) {
    const rows = [];
    const hoursEst = toDecimalHours(month.totals.paidMin);
    const add = (label, est, act, fmt, tol) => {
        if (act === null || act === undefined) {
            rows.push({ label, estimated: fmt(est), actual: '—', diff: '—', status: 'missing' });
            return;
        }
        const d = act - est;
        rows.push({ label, estimated: fmt(est), actual: fmt(act), diff: (d > 0 ? '+' : '') + fmt(d), status: Math.abs(d) <= tol ? 'ok' : 'warn' });
    };
    add('Heures rémunérées', hoursEst, slip.hoursPaid, (n) => `${(Math.round(n * 100) / 100).toString().replace('.', ',')} h`, 0.25);
    add('Salaire brut', month.pay.grossCents, slip.grossCents, euros, Math.max(100, month.pay.grossCents * 0.01));
    add('Net avant impôt', month.pay.netBeforeTaxCents, slip.netBeforeTaxCents, euros, Math.max(100, month.pay.netBeforeTaxCents * 0.01));
    add('Montant versé', month.pay.netAfterTaxCents, slip.paidCents, euros, Math.max(100, month.pay.netAfterTaxCents * 0.01));
    return rows;
}

/**
 * Analyse d'un planning en texte libre (copier-coller ou texte issu de l'OCR).
 *
 * Reconnaît : jours (lundi, lun., …), dates (03/11, 03/11/2026, 3 novembre),
 * horaires (7h45, 07:45, 19h, 19 h 00), séparateurs (-, –, à, au, >, /),
 * pauses (« pause 30 min », « pause 1h », « pause 12h-12h30 »),
 * repos (repos, off, RH, congé, CP, libre, récup, absent, X, —).
 *
 * Ne devine jamais en silence : toute information incertaine produit un
 * `ParseIssue` affiché dans l'écran de vérification.
 */

const DAY_PATTERNS = [
    [/^lun(di)?\.?$/, 1], [/^mar(di)?\.?$/, 2], [/^mer(credi)?\.?$/, 3], [/^jeu(di)?\.?$/, 4],
    [/^ven(dredi)?\.?$/, 5], [/^sam(edi)?\.?$/, 6], [/^dim(anche)?\.?$/, 0],
];
const DAY_TOKEN = /\b(lundi|lun|mardi|mar|mercredi|mer|jeudi|jeu|vendredi|ven|samedi|sam|dimanche|dim)\b\.?/g;
const MONTHS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];
const MONTH_SHORT = {
    janv: 1, jan: 1, fev: 2, fevr: 2, mars: 3, mar: 3, avr: 4, mai: 5, juin: 6, juil: 7, aout: 8, sept: 9, sep: 9, oct: 10, nov: 11, dec: 12,
};
const REST_WORDS = /\b(repos|off|rh|r\.h\.?|conge|conges|cp|libre|recup|recuperation|absent|absence|ferie chome|non travaille|pas de travail|rien)\b|^\s*[x—–-]\s*$/;
const TIME = String.raw `(\d{1,2})\s*(?:h|:)\s*(\d{2})?`;
const TIME_RE = new RegExp(TIME, 'g');
const SEP = String.raw `\s*(?:-|–|—|à|a|au|>|→|\/|jusqu'?a)\s*`;
const PAUSE_WINDOW = new RegExp(String.raw `pause\s*(?:de\s*|:\s*)?${TIME}${SEP}${TIME}`);
const PAUSE_DURATION = /pause\s*(?:de\s*|:\s*)?(?:(\d{1,2})\s*h\s*(\d{2})?|(\d{1,3})\s*(?:min|mn|m\b|'))/;
const PAUSE_PAID = /pause[^,;\n]*\b(payee|remuneree|payée|rémunérée)\b/;
function stripAccents(s) {
    return s.normalize('NFD').replace(/[̀-ͯ]/g, '');
}
/** Corrige les confusions OCR fréquentes dans un contexte numérique. */
function normalizeOcr(s) {
    return s
        .replace(/(?<=\d)[oO]|[oO](?=\d)/g, '0')
        .replace(/(?<=\d)[lI|]|[lI|](?=\d\s*[h:])/g, '1')
        .replace(/(?<=\d)\s*[hH]\s*(?=\d)/g, 'h')
        .replace(/(?<=\d)[.,](?=\d{2}\s*(?:-|–|à|a\b))/g, 'h');
}
function toTime(h, m) {
    const hh = +h, mm = m ? +m : 0;
    if (hh > 24 || mm > 59 || (hh === 24 && mm > 0))
        return { value: null, issue: `Heure invalide « ${h}h${m ?? ''} »` };
    return { value: toHHMM((hh % 24) * 60 + mm) };
}
function findDate(seg) {
    // 03/11/2026, 3/11/26, 03.11
    const num = /\b(\d{1,2})[\/.](\d{1,2})(?:[\/.](\d{2,4}))?\b/.exec(seg);
    if (num && +num[2] >= 1 && +num[2] <= 12 && +num[1] >= 1 && +num[1] <= 31) {
        const y = num[3] ? (num[3].length === 2 ? 2000 + +num[3] : +num[3]) : undefined;
        return { day: +num[1], month: +num[2], year: y, text: num[0] };
    }
    // 2026-11-03
    const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(seg);
    if (iso)
        return { day: +iso[3], month: +iso[2], year: +iso[1], text: iso[0] };
    // 3 novembre 2026 / 1er nov.
    const lit = /\b(\d{1,2})(?:er)?\s+([a-z]{3,9})\.?(?:\s+(\d{4}))?/.exec(seg);
    if (lit) {
        const name = lit[2];
        let month = MONTHS.indexOf(name) + 1;
        if (!month)
            month = MONTH_SHORT[name] ?? 0;
        if (month && +lit[1] >= 1 && +lit[1] <= 31)
            return { day: +lit[1], month, year: lit[3] ? +lit[3] : undefined, text: lit[0] };
    }
    return null;
}
/** Choisit l'année la plus proche de la date de référence. */
function resolveYear(day, month, ref) {
    const refYear = +ref.slice(0, 4);
    let best = null;
    let bestDist = Infinity;
    for (const y of [refYear - 1, refYear, refYear + 1]) {
        const iso = `${y}-${pad(month)}-${pad(day)}`;
        if (!isValidISODate(iso))
            continue;
        const dist = Math.abs(dayNumber(iso) - dayNumber(ref));
        if (dist < bestDist) {
            best = iso;
            bestDist = dist;
        }
    }
    return best;
}
/** Découpe une ligne contenant plusieurs jours (« Lun 7h-19h Mar 6h45-15h »). */
function splitSegments(line) {
    const norm = stripAccents(line.toLowerCase());
    const idx = [];
    DAY_TOKEN.lastIndex = 0;
    let m;
    while ((m = DAY_TOKEN.exec(norm)))
        idx.push(m.index);
    if (idx.length <= 1)
        return [norm];
    const segs = [];
    if (idx[0] > 0 && norm.slice(0, idx[0]).trim())
        segs.push(norm.slice(0, idx[0]));
    idx.forEach((start, i) => segs.push(norm.slice(start, idx[i + 1] ?? norm.length)));
    return segs;
}
let keySeq = 0;
function parsePlanning(text, opts) {
    const src = opts.source === 'ocr' ? normalizeOcr(text) : text;
    const out = [];
    let weekStart = opts.weekStart ?? mondayOf(opts.referenceDate);
    let lastWeekdayIdx = -1; // index lundi=0 … dimanche=6
    let lastDate = null;
    for (const rawLine of src.split(/\r?\n/)) {
        if (!rawLine.trim())
            continue;
        for (const seg of splitSegments(rawLine)) {
            const parsed = parseSegment(seg, rawLine);
            if (!parsed)
                continue;
            const issues = parsed.issues;
            let date = null;
            if (parsed.dateHit) {
                date = parsed.dateHit.year
                    ? `${parsed.dateHit.year}-${pad(parsed.dateHit.month)}-${pad(parsed.dateHit.day)}`
                    : resolveYear(parsed.dateHit.day, parsed.dateHit.month, lastDate ?? opts.referenceDate);
                if (!date || !isValidISODate(date)) {
                    issues.push({ field: 'date', message: `Date « ${parsed.dateHit.text} » invalide` });
                    date = null;
                }
            }
            if (date) {
                if (parsed.weekday !== null && weekdayOf(date) !== parsed.weekday) {
                    issues.push({ field: 'date', message: 'Le jour indiqué ne correspond pas à la date' });
                }
                weekStart = mondayOf(date);
                lastWeekdayIdx = (weekdayOf(date) + 6) % 7;
            }
            else if (parsed.weekday !== null) {
                const idx = (parsed.weekday + 6) % 7;
                if (idx <= lastWeekdayIdx)
                    weekStart = addDays(weekStart, 7); // semaine suivante
                lastWeekdayIdx = idx;
                date = addDays(weekStart, idx);
            }
            else {
                issues.push({ field: 'date', message: 'Aucun jour ni date reconnu' });
            }
            if (date)
                lastDate = date;
            out.push({
                key: `p${++keySeq}`,
                raw: rawLine.trim(),
                date,
                weekday: date ? weekdayOf(date) : parsed.weekday,
                rest: parsed.rest,
                start: parsed.start,
                end: parsed.end,
                breaks: parsed.breaks,
                issues,
            });
        }
    }
    // Doublons de date : on prévient sans supprimer.
    const seen = new Map();
    for (const d of out)
        if (d.date && !d.rest)
            seen.set(d.date, (seen.get(d.date) ?? 0) + 1);
    for (const d of out) {
        if (d.date && !d.rest && (seen.get(d.date) ?? 0) > 1) {
            d.issues.push({ field: 'date', message: 'Plusieurs postes à cette date — vérifiez qu\'il ne s\'agit pas d\'un doublon' });
        }
    }
    return out;
}
function parseSegment(seg, rawLine) {
    let s = stripAccents(seg.toLowerCase()).replace(/\s+/g, ' ').trim();
    if (!s)
        return null;
    const issues = [];
    // Jour de la semaine (premier mot pertinent)
    let weekday = null;
    DAY_TOKEN.lastIndex = 0;
    const dm = DAY_TOKEN.exec(s);
    if (dm) {
        const tok = dm[1];
        for (const [re, wd] of DAY_PATTERNS)
            if (re.test(tok)) {
                weekday = wd;
                break;
            }
        s = s.slice(0, dm.index) + ' ' + s.slice(dm.index + dm[0].length);
    }
    // Pauses (retirées avant la recherche des horaires du poste)
    const breaks = [];
    const paid = PAUSE_PAID.test(s);
    const pw = PAUSE_WINDOW.exec(s);
    if (pw) {
        const a = toTime(pw[1], pw[2]);
        const b = toTime(pw[3], pw[4]);
        if (a.value && b.value)
            breaks.push({ start: a.value, end: b.value, paid });
        else
            issues.push({ field: 'break', message: 'Pause illisible' });
        s = s.replace(pw[0], ' ');
    }
    else {
        const pd = PAUSE_DURATION.exec(s);
        if (pd) {
            const minutes = pd[3] !== undefined ? +pd[3] : +pd[1] * 60 + (pd[2] ? +pd[2] : 0);
            if (minutes > 0 && minutes <= 240)
                breaks.push({ durationMin: minutes, paid });
            else
                issues.push({ field: 'break', message: `Durée de pause inhabituelle (${minutes} min)` });
            s = s.replace(pd[0], ' ');
        }
        else if (/\bpause\b/.test(s)) {
            issues.push({ field: 'break', message: 'Pause mentionnée mais durée non reconnue' });
        }
    }
    // Date (avant les horaires : « 03/11 » ne doit pas être lu comme une heure)
    const dateHit = findDate(s);
    if (dateHit)
        s = s.replace(dateHit.text, ' ');
    // Horaires
    const times = [];
    TIME_RE.lastIndex = 0;
    let tm;
    while ((tm = TIME_RE.exec(s))) {
        // « 7h » isolé n'est une heure que s'il y a h ou : ; la regex l'impose déjà.
        times.push(toTime(tm[1], tm[2]));
    }
    for (const t of times)
        if (t.issue)
            issues.push({ field: 'general', message: t.issue });
    const valid = times.filter((t) => t.value).map((t) => t.value);
    const restWord = REST_WORDS.test(s.replace(/[:;,]/g, ' ').trim());
    let start = null;
    let end = null;
    let rest = false;
    if (valid.length >= 2) {
        start = valid[0];
        end = valid[1];
        if (valid.length > 2)
            issues.push({ field: 'general', message: `${valid.length} horaires trouvés : seuls les deux premiers sont retenus` });
        if (restWord)
            issues.push({ field: 'general', message: 'Mention de repos ET horaires : vérifiez' });
    }
    else if (valid.length === 1) {
        start = valid[0];
        issues.push({ field: 'end', message: 'Heure de fin non reconnue' });
    }
    else if (restWord) {
        rest = true;
    }
    else if (weekday === null && !dateHit) {
        return null; // ligne sans intérêt (titre, signature…)
    }
    else if (/\bnuit\b/.test(s)) {
        issues.push({ field: 'start', message: 'Poste de nuit sans horaires' });
    }
    else {
        issues.push({ field: 'start', message: 'Horaires non reconnus' });
    }
    if (start && end) {
        const [sh, sm] = start.split(':').map(Number);
        const [eh, em] = end.split(':').map(Number);
        let dur = eh * 60 + em - (sh * 60 + sm);
        if (dur <= 0)
            dur += 1440;
        if (dur > 16 * 60)
            issues.push({ field: 'end', message: `Durée de ${Math.floor(dur / 60)} h — inhabituelle, vérifiez` });
        if (dur < 60)
            issues.push({ field: 'end', message: 'Poste de moins d\'une heure — vérifiez' });
        if (sm % 5 !== 0 || em % 5 !== 0)
            issues.push({ field: 'general', message: 'Minutes inhabituelles (lecture à confirmer)' });
    }
    void rawLine;
    return { weekday, dateHit, rest, start, end, breaks, issues };
}
/** Une journée importée est-elle sûre ? (aucun problème signalé) */
function isCertain(d) {
    return d.issues.length === 0 && !!d.date && (d.rest || (!!d.start && !!d.end));
}

/**
 * Extraction indicative des montants d'un bulletin de paie (texte OCR).
 * Les valeurs extraites sont TOUJOURS présentées pour validation humaine.
 */

const AMOUNT = /(-?\d{1,3}(?:[   .]\d{3})*,\d{2}|-?\d+[.,]\d{2})(?!\d)/g;
function parseAmountToCents(s) {
    const clean = s.replace(/[\s  ]/g, '');
    let normalized;
    if (/,\d{2}$/.test(clean))
        normalized = clean.replace(/\./g, '').replace(',', '.');
    else
        normalized = clean;
    const v = Number(normalized);
    return Number.isFinite(v) ? Math.round(v * 100) : null;
}
function lastAmount(line) {
    const all = line.match(AMOUNT);
    if (!all || all.length === 0)
        return null;
    return parseAmountToCents(all[all.length - 1]);
}
function parsePayslip(text) {
    const res = { hoursPaid: null, grossCents: null, netBeforeTaxCents: null, paidCents: null, found: [] };
    for (const raw of text.split(/\r?\n/)) {
        const l = stripAccents(raw.toLowerCase());
        if (res.grossCents === null && /(salaire|total)\s+brut/.test(l)) {
            const v = lastAmount(raw);
            if (v !== null) {
                res.grossCents = v;
                res.found.push(raw.trim());
            }
        }
        else if (/net\s+(a\s+payer\s+)?avant\s+impot/.test(l)) {
            const v = lastAmount(raw);
            if (v !== null && res.netBeforeTaxCents === null) {
                res.netBeforeTaxCents = v;
                res.found.push(raw.trim());
            }
        }
        else if (res.paidCents === null && /net\s+(a\s+payer|paye|verse)/.test(l)) {
            const v = lastAmount(raw);
            if (v !== null) {
                res.paidCents = v;
                res.found.push(raw.trim());
            }
        }
        else if (res.hoursPaid === null && /(total\s+heures|heures\s+(payees|travaillees|normales)|nb\s+heures)/.test(l)) {
            const m = /(\d{1,3}(?:[.,]\d{1,2})?)\s*h?\s*$/.exec(raw.trim()) ?? /(\d{1,3}[.,]\d{1,2})/.exec(raw);
            if (m) {
                res.hoursPaid = Number(m[1].replace(',', '.'));
                res.found.push(raw.trim());
            }
        }
    }
    return res;
}

/** UUID v4 (expo-crypto sur mobile, crypto natif sinon). */
function uuid() {
    const g = globalThis;
    if (g.crypto?.randomUUID)
        return g.crypto.randomUUID();
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return require('expo-crypto').randomUUID();
    }
    catch {
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
            const r = (Math.random() * 16) | 0;
            return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
        });
    }
}

/**
 * Construction du relevé d'heures mensuel (indépendant de l'interface) :
 * lignes du tableau, version HTML (→ PDF via expo-print) et tableau Excel.
 */



function observationsOf(d, note) {
    const o = [];
    if (d.endsNextDay)
        o.push('fin J+1');
    if (d.nightMin)
        o.push(`nuit ${formatDuration(d.nightMin)}`);
    if (d.sundayMin)
        o.push('dimanche');
    if (d.holidayMin)
        o.push('férié');
    if (d.overtimeMin)
        o.push(`HS ${formatDuration(d.overtimeMin)}`);
    o.push(...d.observations);
    if (note)
        o.push(note);
    return o.join(' · ');
}
function totalRow(kind, label, t) {
    return {
        kind, date: label, jour: '', debut: '', fin: '', pause: formatDuration(t.breakMin), total: formatDuration(t.paidMin),
        normales: formatDuration(t.normalMin), majorees: formatDuration(t.premiumMin),
        observations: [t.nightMin && `nuit ${formatDuration(t.nightMin)}`, t.sundayMin && `dim. ${formatDuration(t.sundayMin)}`,
            t.holidayMin && `férié ${formatDuration(t.holidayMin)}`, t.overtimeMin && `HS ${formatDuration(t.overtimeMin)}`].filter(Boolean).join(' · '),
        num: { pause: toDecimalHours(t.breakMin), total: toDecimalHours(t.paidMin), normales: toDecimalHours(t.normalMin), majorees: toDecimalHours(t.premiumMin) },
    };
}
function buildReleveRows(m, notes = {}) {
    const rows = [];
    const byDate = new Map();
    for (const d of m.days) {
        if (!byDate.has(d.date))
            byDate.set(d.date, []);
        byDate.get(d.date).push(d);
    }
    const last = daysInMonth(m.year, m.month);
    for (let day = 1; day <= last; day++) {
        const date = `${m.year}-${pad(m.month)}-${pad(day)}`;
        const wd = weekdayOf(date);
        const list = byDate.get(date);
        if (list) {
            for (const d of list) {
                rows.push({
                    kind: 'day', date: formatDateFR(date), jour: FR_WEEKDAYS_SHORT[wd], debut: d.start.replace(':', 'h'), fin: d.end.replace(':', 'h'),
                    pause: d.breakMin ? formatDuration(d.breakMin) : '', total: formatDuration(d.paidMin), normales: formatDuration(d.normalMin),
                    majorees: d.premiumMin ? formatDuration(d.premiumMin) : '', observations: observationsOf(d, notes[d.shiftId]),
                    num: { pause: toDecimalHours(d.breakMin), total: toDecimalHours(d.paidMin), normales: toDecimalHours(d.normalMin), majorees: toDecimalHours(d.premiumMin) },
                });
            }
        }
        else {
            rows.push({ kind: 'rest', date: formatDateFR(date), jour: FR_WEEKDAYS_SHORT[wd], debut: '', fin: '', pause: '', total: '', normales: '', majorees: '', observations: 'repos' });
        }
        // Total hebdomadaire le dimanche (ou au dernier jour du mois pour une semaine incomplète)
        if (wd === 0 || day === last) {
            const monday = mondayOf(date);
            const w = m.weeks.find((x) => x.weekStart === monday);
            if (wd === 0 || monday <= date) {
                rows.push(totalRow('week', `Semaine du ${formatDateFR(monday).slice(0, 5)}`, w ?? sumTotals([])));
            }
        }
    }
    rows.push(totalRow('month', `Total ${monthLabel(m.year, m.month)}`, m.totals));
    return rows;
}
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function buildReleveHtml(m, employeeName, companyName, notes = {}) {
    const rows = buildReleveRows(m, notes);
    const p = m.pay;
    const tr = rows.map((r) => `<tr class="${r.kind}"><td>${esc(r.date)}</td><td>${r.jour}</td><td>${r.debut}</td><td>${r.fin}</td><td>${r.pause}</td><td><b>${r.total}</b></td><td>${r.normales}</td><td>${r.majorees}</td><td class="obs">${esc(r.observations)}</td></tr>`).join('');
    const payRows = p.lines.map((l) => `<tr><td>${esc(l.label)}</td><td>${esc(l.base ?? '')}</td><td class="num">${euros(l.amountCents)}</td></tr>`).join('');
    return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>Relevé ${monthLabel(m.year, m.month)}</title>
<style>
@page { size: A4 landscape; margin: 12mm; }
body { font-family: -apple-system, Roboto, Helvetica, Arial, sans-serif; font-size: 9.5pt; color: #111; }
h1 { font-size: 15pt; margin: 0 0 2mm; } .meta { color: #444; margin-bottom: 4mm; }
table { width: 100%; border-collapse: collapse; margin-bottom: 5mm; }
th, td { border: 0.5pt solid #9aa5b1; padding: 1.2mm 1.6mm; text-align: center; }
th { background: #0b1f33; color: #fff; font-weight: 600; }
td.obs { text-align: left; font-size: 8.5pt; color: #333; }
tr.rest td { color: #8a94a0; background: #fafbfc; }
tr.week td { background: #e8eef5; font-weight: 600; }
tr.month td { background: #0b1f33; color: #fff; font-weight: 700; }
.pay td:first-child { text-align: left; } .num { text-align: right; white-space: nowrap; }
.tot td { font-weight: 700; background: #e8eef5; }
.disclaimer { font-size: 8pt; color: #555; margin-top: 3mm; }
.grid { display: flex; gap: 6mm; } .grid > div { flex: 1; }
</style></head><body>
<h1>Relevé d'heures — ${monthLabel(m.year, m.month)}</h1>
<div class="meta">${esc(employeeName)} · ${esc(companyName)} · ${m.totals.workedDays} journées travaillées · édité le ${formatDateFR(new Date().toISOString().slice(0, 10))}</div>
<table><thead><tr><th>Date</th><th>Jour</th><th>Début</th><th>Fin</th><th>Pause</th><th>Total jour</th><th>H. normales</th><th>H. majorées</th><th>Observations</th></tr></thead><tbody>${tr}</tbody></table>
<div class="grid"><div>
<table><thead><tr><th colspan="2">Synthèse des heures</th></tr></thead><tbody>
<tr><td style="text-align:left">Heures rémunérées</td><td class="num"><b>${formatDuration(m.totals.paidMin)}</b> (${toDecimalHours(m.totals.paidMin)} h)</td></tr>
<tr><td style="text-align:left">Heures normales</td><td class="num">${formatDuration(m.totals.normalMin)}</td></tr>
<tr><td style="text-align:left">Heures majorées</td><td class="num">${formatDuration(m.totals.premiumMin)}</td></tr>
<tr><td style="text-align:left">dont nuit</td><td class="num">${formatDuration(m.totals.nightMin)}</td></tr>
<tr><td style="text-align:left">dont dimanche</td><td class="num">${formatDuration(m.totals.sundayMin)}</td></tr>
<tr><td style="text-align:left">dont jours fériés</td><td class="num">${formatDuration(m.totals.holidayMin)}</td></tr>
<tr><td style="text-align:left">Heures supplémentaires</td><td class="num">${formatDuration(m.totals.overtimeMin)}</td></tr>
<tr><td style="text-align:left">Pauses</td><td class="num">${formatDuration(m.totals.breakMin)}</td></tr>
</tbody></table></div><div>
<table class="pay"><thead><tr><th>Rémunération estimée</th><th>Base</th><th>Montant</th></tr></thead><tbody>${payRows}
<tr class="tot"><td>Total brut estimé</td><td></td><td class="num">${euros(p.grossCents)}</td></tr>
${p.detail?.lignes ? p.detail.lignes.map((l) => `<tr><td style="text-align:left">${l.libelle}</td><td>${l.unite === 'h' ? `${Math.round(l.base * 100) / 100} h × ${l.taux} €` : `${euros(Math.round(l.base))} × ${l.taux} %`}</td><td class="num">${l.montantCents > 0 ? '+' : '−'}${euros(Math.abs(l.montantCents))}</td></tr>`).join('') + `<tr><td>Total des cotisations (${p.detail.niveauLibelle.toLowerCase()})</td><td></td><td class="num">−${euros(p.contributionsCents)}</td></tr>` : `<tr><td>Cotisations estimées (${m.paramsUsed.net.contributionsPct} %)</td><td></td><td class="num">−${euros(p.contributionsCents)}</td></tr>`}
${p.indemnitiesNotSubjectCents ? `<tr><td>Indemnités non soumises</td><td></td><td class="num">${euros(p.indemnitiesNotSubjectCents)}</td></tr>` : ''}
<tr class="tot"><td>Net estimé avant impôt</td><td></td><td class="num">${euros(p.netBeforeTaxCents)}</td></tr>
${p.withholdingCents ? `<tr><td>Prélèvement à la source estimé</td><td></td><td class="num">−${euros(p.withholdingCents)}</td></tr><tr class="tot"><td>Net estimé après impôt</td><td></td><td class="num">${euros(p.netAfterTaxCents)}</td></tr>` : ''}
</tbody></table></div></div>
<div class="disclaimer">Document établi par le salarié à titre de contrôle personnel. Les montants sont des ESTIMATIONS calculées selon les paramètres indiqués ci-dessous ; seul le bulletin de paie de l'employeur fait foi.<br>${p.assumptions.map(esc).join('<br>')}</div>
</body></html>`;
}
/** Tableau (array of arrays) pour l'export Excel. Nombres en heures décimales. */
function buildReleveSheet(m, employeeName, notes = {}) {
    const rows = buildReleveRows(m, notes);
    const aoa = [
        [`Relevé d'heures — ${monthLabel(m.year, m.month)} — ${employeeName}`],
        [],
        ['Date', 'Jour', 'Début', 'Fin', 'Pause (h)', 'Total jour (h)', 'H. normales (h)', 'H. majorées (h)', 'Observations'],
    ];
    for (const r of rows) {
        aoa.push([r.date, r.jour, r.debut, r.fin, r.num?.pause ?? '', r.num?.total ?? '', r.num?.normales ?? '', r.num?.majorees ?? '', r.observations]);
    }
    aoa.push([]);
    aoa.push(['Rémunération estimée', '', '', '', '', '', '', 'Montant (€)']);
    for (const l of m.pay.lines)
        aoa.push([l.label, l.base ?? '', '', '', '', '', '', l.amountCents / 100]);
    aoa.push(['Total brut estimé', '', '', '', '', '', '', m.pay.grossCents / 100]);
    if (m.pay.detail?.lignes) {
        for (const l of m.pay.detail.lignes)
            aoa.push([l.libelle, l.unite === 'h' ? `${String(Math.round(l.base * 100) / 100).replace('.', ',')} h × ${String(l.taux).replace('.', ',')} €` : `${String((Math.round(l.base) / 100).toFixed(2)).replace('.', ',')} € × ${String(l.taux).replace('.', ',')} %`, '', '', '', '', '', l.montantCents / 100]);
        aoa.push([`Total des cotisations (${m.pay.detail.niveauLibelle.toLowerCase()})`, '', '', '', '', '', '', -m.pay.contributionsCents / 100]);
    }
    else
        aoa.push(['Cotisations estimées', `${String(m.paramsUsed.net.contributionsPct).replace('.', ',')} % du brut`, '', '', '', '', '', -m.pay.contributionsCents / 100]);
    aoa.push(['Net estimé avant impôt', '', '', '', '', '', '', m.pay.netBeforeTaxCents / 100]);
    if (m.pay.detail?.lignes && (m.pay.detail.acompteCents || m.pay.detail.retenuesCents)) {
        aoa.push(['Acompte et autres retenues', '', '', '', '', '', '', -(m.pay.detail.acompteCents + m.pay.detail.retenuesCents) / 100]);
        aoa.push(['Net à payer estimé', '', '', '', '', '', '', m.pay.detail.netAPayerCents / 100]);
    }
    aoa.push([]);
    aoa.push(['Estimation non contractuelle — seul le bulletin de paie fait foi.']);
    return aoa;
}
function exportFileName(m, employeeName, ext) {
    const slug = employeeName.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
    return `releve-${m.year}-${pad(m.month)}-${slug || 'salarie'}.${ext}`;
}
