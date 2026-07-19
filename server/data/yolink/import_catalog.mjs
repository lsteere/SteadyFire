// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Larry Steere

// ============================================================================
// YoLink published-API catalog importer  (OFFLINE DEV TOOL — not runtime)
// ============================================================================
// Fetches each device-type page from YoLink's published docs (doc.yosmart.com)
// and parses the Param/Value/Desc tables into a faithful NATIVE catalog: per
// device type, every documented method (function) and every response state
// field (attribute), with normalized type / required / enum / description.
//
// This mirrors how Matter's full cluster/attribute surface is ingested from the
// spec — YoLink just publishes docs as HTML instead of a machine schema, so we
// parse the HTML. The runtime adapter NEVER touches the web; it reads only the
// committed seed. If YoLink restructures their docs this breaks HERE, at dev
// time — re-run, review the diff, commit. Production is unaffected.
//
// Deterministic regex table-parse (no third-party HTML lib, per project rules).
// Pages are cached under ./cache/ so re-runs are offline & diffable.
//
// Emits:
//   ./catalog.json                         — structured catalog (map-authoring aid)
//   ../sql/yolink_doc_baseload.sql          — base-load helper (INSERT OR IGNORE) that
//                                             adds only newly-documented rows; a DEV AID
//                                             applied to your working DB, NOT a shipping
//                                             artifact (ship curated state via
//                                             dump-and-reload-migration — see migrations/README.md)
//
// Usage:  node server/data/yolink/import_catalog.mjs [Type ...]
// ============================================================================

import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE  = dirname(fileURLToPath(import.meta.url));
const BASE  = 'http://doc.yosmart.com/docs/yolinkapi';
const CACHE = join(HERE, 'cache');
if (!existsSync(CACHE)) mkdirSync(CACHE, { recursive: true });

// The full documented device-type list (from the docs sidebar). Debugger and
// other non-device pages are intentionally omitted.
const TYPES = process.argv.slice(2).length ? process.argv.slice(2) : [
  'COSmokeSensor','CSDevice','CellularHub','Dimmer','DoorSensor','Finger',
  'GarageDoor','Hub','IPCamera','InfraredRemoter','LeakSensor','Lock','LockV2',
  'Manipulator','MotionSensor','MultiOutlet','Outlet','PowerFailureAlarm','Siren',
  'SmartRemoter','SoilThcSensor','SpeakerHub','Sprinkler','SprinklerV2','Switch',
  'Thermostat','THSensor','VibrationSensor','WaterDepthSensor','WaterLeakController',
  'WaterMeterController',
];

// YoLink's docs are loose about type tokens; normalize to a canonical set so the
// seed is tidy (Float/Double/number -> float, Boolean/boolean -> bool, ...).
const TYPE_NORM = {
  boolean:'bool', bool:'bool',
  integer:'int', int:'int', long:'int',
  float:'float', double:'float', number:'float',
  string:'string', date:'date', datetime:'date',
  array:'array', object:'object', none:null,
};
const normType = t => t == null ? null : (TYPE_NORM[t.toLowerCase()] ?? t.toLowerCase());

const strip = s => s.replace(/<[^>]+>/g, '');
const unesc = s => s.replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>')
                    .replace(/&#x27;/g,"'").replace(/&quot;/g,'"').replace(/&#x2F;/g,'/')
                    .replace(/​/g,'').replace(/<!--\s*-->/g,'');
const clean = s => unesc(strip(s)).replace(/\s+/g,' ').trim();

async function fetchPage(type) {
  const file = join(CACHE, `${type}.html`);
  if (existsSync(file)) return readFileSync(file, 'utf-8');
  const res = await fetch(`${BASE}/${type}/`);
  if (!res.ok) { console.warn(`  ! ${type}: HTTP ${res.status}`); return null; }
  const html = await res.text();
  writeFileSync(file, html);
  return html;
}

// "<Float,Necessary>" -> { type:'Float', required:true }; literal otherwise.
function parseValue(v) {
  const m = v.match(/^<\s*([A-Za-z]+)\s*(?:,\s*(Necessary|Optional)\s*)?>/);
  if (m) return { type: m[1], required: m[2] !== 'Optional' };
  return { type: null, required: null, literal: v || null };
}

// Enum tokens ["normal","alert"] live in the Desc column.
function parseEnum(desc) {
  const m = desc.match(/\[([^\]]+)\]/);
  if (!m) return null;
  const items = m[1].split(',').map(s => s.trim().replace(/^["']|["']$/g,'')).filter(Boolean);
  return items.length ? items : null;
}

function tableRows(tableHtml) {
  const rows = [];
  for (const tr of tableHtml.match(/<tr[\s\S]*?<\/tr>/g) || []) {
    const tds = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => clean(m[1]));
    if (tds.length) rows.push(tds);
  }
  return rows;
}

function sections(html) {
  const out = [], re = /<h2[^>]*>([\s\S]*?)<\/h2>/g, marks = [];
  let m; while ((m = re.exec(html))) marks.push({ title: clean(m[1]), start: m.index, end: re.lastIndex });
  for (let i = 0; i < marks.length; i++) {
    out.push({ title: marks[i].title,
               body: html.slice(marks[i].end, i + 1 < marks.length ? marks[i + 1].start : html.length) });
  }
  return out;
}

function parseType(type, html) {
  const methods = [];               // { method, params:[{name,type,required,desc}] }
  const attrMap = new Map();        // field -> { field,type,required,enum,desc }
  for (const sec of sections(html)) {
    const hm = sec.title.match(/^\d+\.\s*([A-Za-z0-9]+\.[A-Za-z0-9]+)/);
    for (const t of sec.body.match(/<table[\s\S]*?<\/table>/g) || []) {
      const rows = tableRows(t);
      if (!rows.length) continue;
      if (rows.some(r => r[0] === 'method')) {
        const name = rows.find(r => r[0] === 'method')?.[1] || (hm && hm[1]);
        if (!name || methods.some(x => x.method === name)) continue;
        methods.push({ method: name, params: rows.filter(r => r[0] !== 'method').map(([p,v,d]) => {
          const pv = parseValue(v || '');
          return { name: p, type: normType(pv.type), required: pv.required, desc: d || '' };
        }) });
      } else {
        for (const [p,v,d] of rows) {
          if (!p.startsWith('data.')) continue;
          const field = p.slice(5);
          const pv = parseValue(v || '');
          if (field === '' || normType(pv.type) === 'object' || attrMap.has(field)) continue;
          attrMap.set(field, { field, type: normType(pv.type), required: pv.required,
                               enum: parseEnum(d || ''), desc: d || '' });
        }
      }
    }
  }
  return { type, methods, attributes: [...attrMap.values()] };
}

// ── SQL emit ────────────────────────────────────────────────────────────────
const lit = v => v == null ? 'NULL'
  : typeof v === 'number' ? String(v)
  : typeof v === 'boolean' ? (v ? '1' : '0')
  : `'${String(v).replace(/'/g, "''")}'`;

function toSql(catalog) {
  const L = [
    '-- ============================================================================',
    '-- YoLink native catalog BASE-LOAD  (GENERATED by import_catalog.mjs — DO NOT hand-edit)',
    '-- Adds only newly-documented rows to the yolink_*_dict tables via',
    '-- INSERT ... ON CONFLICT DO NOTHING — NEVER overwrites existing rows, so developer',
    '-- curation (suppress_*/precision/system_name) is preserved. This is a DEV AID applied',
    '-- to your working DB, NOT a shipping artifact: after loading + curating, ship the',
    '-- result with dump-and-reload-migration (see server/data/migrations/README.md).',
    '-- Regenerate:  node server/data/yolink/import_catalog.mjs',
    '-- ============================================================================',
    '', 'BEGIN;', '',
  ];
  for (const { type, methods, attributes } of Object.values(catalog)) {
    L.push(`-- ${type} — ${attributes.length} fields, ${methods.length} methods`);
    L.push(`INSERT INTO yolink_type_dict (yolink_type, system_name, description) VALUES (${lit(type)}, ${lit(type)}, NULL) ON CONFLICT DO NOTHING;`);
    for (const a of attributes) {
      L.push(`INSERT INTO yolink_attribute_dict (yolink_type, field, data_type, is_required, enum_values, description) VALUES (`
        + `${lit(type)}, ${lit(a.field)}, ${lit(a.type)}, ${lit(!!a.required)}, ${lit(a.enum ? JSON.stringify(a.enum) : null)}, ${lit(a.desc || null)}) ON CONFLICT DO NOTHING;`);
    }
    for (const m of methods) {
      const params = m.params.length ? m.params : [{ name:'', type:null, required:false, desc:'' }];
      for (const p of params) {
        L.push(`INSERT INTO yolink_function_dict (yolink_type, method, param_name, param_type, is_required, description) VALUES (`
          + `${lit(type)}, ${lit(m.method)}, ${lit(p.name || '')}, ${lit(p.type)}, ${lit(!!p.required)}, ${lit(p.desc || null)}) ON CONFLICT DO NOTHING;`);
      }
    }
    L.push('');
  }
  L.push('COMMIT;', '');
  return L.join('\n');
}

// ── run ─────────────────────────────────────────────────────────────────────
const catalog = {};
for (const type of TYPES) {
  const html = await fetchPage(type);
  if (!html) continue;
  const parsed = parseType(type, html);
  catalog[type] = parsed;
  console.log(`  ${type}: ${parsed.methods.length} methods, ${parsed.attributes.length} attributes`);
}

writeFileSync(join(HERE, 'catalog.json'), JSON.stringify(catalog, null, 2));
writeFileSync(join(HERE, '..', 'sql', 'yolink_doc_baseload.sql'), toSql(catalog));
console.log(`\nWrote ${Object.keys(catalog).length} types -> catalog.json + yolink_doc_baseload.sql`);
console.log('Apply the base-load to your working DB, curate, then ship with dump-and-reload-migration.');
