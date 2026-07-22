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
// parse the HTML. The runtime adapter NEVER touches the web, and never reads
// this catalog: it loads only ../definitions.json. If YoLink restructures their
// docs this breaks HERE, at dev time — re-run, review the diff, commit.
// Production is unaffected.
//
// Deterministic regex table-parse (no third-party HTML lib, per project rules).
// Pages are cached under ./cache/ so re-runs are offline & diffable.
//
// Emits:
//   ./catalog.json  — the full documented surface of every device type. Reference
//                     material for AUTHORING ../definitions.json by hand (which
//                     fields exist, their types and enum tokens) and the source
//                     the definitions lint checks mapped fields against. Dev-only:
//                     this whole directory is export-ignore'd from releases.
//
// Usage:  node server/data/yolink/dev/import_catalog.mjs [Type ...]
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
console.log(`\nWrote ${Object.keys(catalog).length} types -> catalog.json`);
console.log('Apply the base-load to your working DB, curate, then ship with dump-and-reload-migration.');
