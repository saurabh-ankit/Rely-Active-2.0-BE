#!/usr/bin/env node
import 'dotenv/config'
import mysql from 'mysql2/promise'

/**
 * Bless Homes Structure & DB Seeder (separate from yesterday's seed-uat-dummy-data.mjs).
 * Includes:
 *   0. DB updates (via MySQL): 7 new Departments + descriptions on MED/FNB/HK,
 *      and nullable `tenureType` (RTL, RENTAL, SHORT_STAY) + `contractEndDate` on `residents`.
 *   1. 5 Blocks (RB1, RB2, RB3, RB4, Common Building) + Studios, 1BHK, 2BHK, Guest Rooms (1-9), Offices
 *   2. Property Amenities (hostels, laundry, nursing stations, dining, pool, gym, store, salon, spa, etc.)
 *   3. Bookable Venues (Amphitheatre, Rooftop Event Spaces, VIP Dining, Community Dining, Recreation Space)
 *
 * Usage:
 *   node scripts/seed-bless-homes-structure.mjs --dry-run
 *   node scripts/seed-bless-homes-structure.mjs
 *   node scripts/seed-bless-homes-structure.mjs --db-only
 *   node scripts/seed-bless-homes-structure.mjs --api-only
 */

const BASE_URL = `http://localhost:${process.env.PORT || 3002}/api/v1`
const TOKEN = process.env.TOKEN || ''
let LOCATION_ID = process.env.LOCATION_ID || ''
const DRY_RUN = process.env.DRY_RUN === '1' || process.env.DRY_RUN === 'true' || process.argv.includes('--dry-run')
const DB_ONLY = process.argv.includes('--db-only')
const API_ONLY = process.argv.includes('--api-only') || process.env.SKIP_DB === '1'

const stats = { ok: 0, skipped: 0, failed: 0 }
const norm = (s) => String(s || '').trim().toLowerCase()

async function api(method, path, body) {
  if (DRY_RUN && method !== 'GET') {
    console.log(`  [DRY-RUN] ${method} ${path}`)
    return { success: true, data: { id: `dry-run-${Math.random().toString(36).slice(2, 8)}` } }
  }
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'x-location-id': LOCATION_ID,
      'x-property-id': LOCATION_ID,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const text = await res.text()
  let json = {}
  try {
    json = text ? JSON.parse(text) : {}
  } catch {
    json = { success: false, message: text }
  }
  if (!res.ok) {
    throw new Error(`${method} ${path} -> ${res.status}: ${json?.message || json?.error || `HTTP ${res.status}`}`)
  }
  return json
}

function unwrapList(res) {
  if (Array.isArray(res?.data)) return res.data
  if (Array.isArray(res?.data?.rows)) return res.data.rows
  if (Array.isArray(res?.data?.items)) return res.data.items
  if (Array.isArray(res?.data?.venues)) return res.data.venues
  if (Array.isArray(res)) return res
  return []
}

const logOk = (m) => {
  stats.ok++
  console.log(`  [OK]   ${m}`)
}
const logSkip = (m) => {
  stats.skipped++
  console.log(`  [SKIP] ${m}`)
}
const logErr = (m, e) => {
  stats.failed++
  console.error(`  [ERR]  ${m}: ${e?.message || e}`)
}

// ─── Bless Homes Structure Spec ──────────────────────────────────────────────

const BLOCKS = [
  {
    block_name: 'Resident Block 1 (RB1)',
    aliases: ['rb1', 'resident block 1', 'resident block 1 (rb1)'],
    prefix: 'RB1-',
    floors: 3,
    units_per_floor: 16,
    counts: { studio: 12, '1BHK': 36, '2BHK': 0 },
  },
  {
    block_name: 'Resident Block 2 (RB2)',
    aliases: ['rb2', 'resident block 2', 'resident block 2 (rb2)'],
    prefix: 'RB2-',
    floors: 3,
    units_per_floor: 14,
    counts: { studio: 2, '1BHK': 17, '2BHK': 22 },
  },
  {
    block_name: 'Resident Block 3 (RB3)',
    aliases: ['rb3', 'resident block 3', 'resident block 3 (rb3)'],
    prefix: 'RB3-',
    floors: 5,
    units_per_floor: 14,
    counts: { studio: 20, '1BHK': 50, '2BHK': 0 },
  },
  {
    block_name: 'Resident Block 4 (RB4)',
    aliases: ['rb4', 'resident block 4', 'resident block 4 (rb4)'],
    prefix: 'RB4-',
    floors: 6,
    units_per_floor: 12,
    counts: { studio: 0, '1BHK': 48, '2BHK': 24 },
  },
  {
    block_name: 'Common Building',
    aliases: ['common', 'common building'],
    prefix: 'CB-',
    floors: 1,
    units_per_floor: 10,
    explicitUnits: [
      ...Array.from({ length: 9 }, (_, i) => ({ unit_number: `Guest Room ${i + 1}`, unit_type: 'studio' })),
      { unit_number: 'Offices', unit_type: 'office' },
    ],
  },
]

const AMENITIES = [
  { name: "Men's Hostel (RB1)", description: 'Resident Block 1' },
  { name: 'Laundry (RB1)', description: 'Resident Block 1' },
  { name: 'Nursing Station (RB2)', description: 'Resident Block 2' },
  { name: 'Ladies Hostel (RB2)', description: 'Resident Block 2' },
  { name: 'Community Dining (RB3)', description: 'Resident Block 3' },
  { name: 'Swimming Pool', description: 'Resident Block 3' },
  { name: 'VIP Dining (RB3)', description: 'Resident Block 3' },
  { name: 'Gym (RB3)', description: 'Resident Block 3' },
  { name: 'Convenience Store (RB3)', description: 'Resident Block 3' },
  { name: 'Salon (RB3)', description: 'Resident Block 3' },
  { name: 'Nursing Station (RB3)', description: 'Resident Block 3' },
  { name: 'Amphitheatre (RB3)', description: 'Resident Block 3' },
  { name: 'Rooftop Event Space (RB3)', description: 'Resident Block 3' },
  { name: 'Rooftop Event Space (RB4)', description: 'Resident Block 4' },
  { name: 'Laundry (RB4)', description: 'Resident Block 4' },
  { name: 'Offices', description: 'Common Building' },
  { name: 'Kitchen', description: 'Common Building' },
  { name: 'Community Dining (Common Building)', description: 'Common Building' },
  { name: 'Staff Dining', description: 'Common Building' },
  { name: 'Spa', description: 'Common Building' },
  { name: 'Recreation Space', description: 'Common Building' },
]

const VENUES = [
  { name: 'Amphitheatre (RB3)', occupancy: 100, keyFeatures: 'Open-air seating, Audio', otherServices: 'Resident Block 3' },
  { name: 'Rooftop Event Space (RB3)', occupancy: 80, keyFeatures: 'Rooftop venue, Lighting', otherServices: 'Resident Block 3' },
  { name: 'Rooftop Event Space (RB4)', occupancy: 80, keyFeatures: 'Rooftop venue, Lighting', otherServices: 'Resident Block 4' },
  { name: 'VIP Dining (RB3)', occupancy: 30, keyFeatures: 'Private dining setup', otherServices: 'Resident Block 3' },
  { name: 'Community Dining (RB3)', occupancy: 120, keyFeatures: 'Buffet Setup', otherServices: 'Resident Block 3' },
  { name: 'Community Dining (Common)', occupancy: 120, keyFeatures: 'Buffet Setup', otherServices: 'Common Building' },
  { name: 'Recreation Space (Common)', occupancy: 50, keyFeatures: 'Indoor games, Lounge', otherServices: 'Common Building' },
]

const NEW_DEPARTMENTS = [
  {
    code: 'MKT',
    name: 'Marketing & Communications',
    description:
      'CRM, campaigns, lead management, contracts, promotions, prospect conversion, guests and trial stays',
  },
  {
    code: 'RR',
    name: 'Resident Relations',
    description:
      'Resident onboarding, events, activities, concierge, partner services - salon, physio, spa celebrations',
  },
  {
    code: 'ADM',
    name: 'Admin',
    description:
      'Government representation, permits, licenses, property maintenance & asset management, IT management, security, transport coordination',
  },
  {
    code: 'PROC',
    name: 'Procurement',
    description: 'Non provision stores including pharmacy, convenience store and central stores (Under Finance)',
  },
  { code: 'FIN', name: 'Finance', description: 'Invoicing, banking, compliances' },
  { code: 'HR', name: 'HR', description: 'Recruitment, onboarding, training, compliances' },
  { code: 'LEG', name: 'Legal', description: 'Contracts, documentation, compliances' },
]

const EXISTING_DEPARTMENT_UPDATES = [
  {
    code: 'MED',
    description:
      'Nursing care, doctor appointments, next of kin communication, hospital engagement, resident onboarding health assessment',
  },
  {
    code: 'FNB',
    description:
      'Production and Service. Community dining, room orders, special orders, event catering, provisions procurement',
  },
  { code: 'HK', description: 'Property management, landscaping, and laundry services' },
]

async function runDbUpdates() {
  console.log('0) Seeding Bless Homes Departments in DB...')
  const dbConfig = {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASS ?? process.env.DB_PASSWORD ?? '',
    database: process.env.DB_NAME || 'rely_active_2_0',
  }

  let conn
  try {
    conn = await mysql.createConnection(dbConfig)
  } catch (err) {
    logErr(`MySQL connect (${dbConfig.host}:${dbConfig.port}/${dbConfig.database})`, err)
    return
  }

  try {
    for (const d of NEW_DEPARTMENTS) {
      const [rows] = await conn.execute('SELECT id FROM departments WHERE code = ? LIMIT 1', [d.code])
      if (rows.length > 0) {
        logSkip(`Department ${d.name} (${d.code}) already exists`)
      } else if (DRY_RUN) {
        console.log(`  [DRY-RUN] INSERT department ${d.name} (${d.code})`)
        logOk(`Department ${d.name} (${d.code})`)
      } else {
        await conn.execute(
          'INSERT INTO departments (id, name, code, description, isActive, createdAt, updatedAt) VALUES (UUID(), ?, ?, ?, 1, NOW(), NOW())',
          [d.name, d.code, d.description],
        )
        logOk(`Department ${d.name} (${d.code})`)
      }
    }

    for (const d of EXISTING_DEPARTMENT_UPDATES) {
      if (DRY_RUN) {
        console.log(`  [DRY-RUN] UPDATE department ${d.code} description`)
      } else {
        await conn.execute('UPDATE departments SET description = ?, updatedAt = NOW() WHERE code = ?', [
          d.description,
          d.code,
        ])
      }
      logOk(`Updated description for ${d.code}`)
    }
  } catch (err) {
    logErr('DB updates', err)
  } finally {
    await conn.end()
  }
  console.log('')
}

// ─── Runner ──────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n🚀 Bless Homes Structure & DB Seeder`)
  console.log(`   BASE_URL    : ${BASE_URL}`)
  console.log(`   LOCATION_ID : ${LOCATION_ID}`)
  console.log(`   DRY_RUN     : ${DRY_RUN}\n`)

  if (!API_ONLY) {
    await runDbUpdates()
  }
  if (DB_ONLY) {
    console.log(`\n✅ Done! OK: ${stats.ok} | Skipped: ${stats.skipped} | Failed: ${stats.failed}\n`)
    return
  }

  if (!TOKEN) {
    console.error('❌ TOKEN is required for API seeding. Example:')
    console.error('   TOKEN="<jwt>" LOCATION_ID="<property-uuid>" node scripts/seed-bless-homes-structure.mjs')
    process.exit(1)
  }

  if (!LOCATION_ID) {
    const propsRes = await api('GET', '/properties')
    const props = unwrapList(propsRes)
    if (!props.length) {
      console.error('❌ No properties found and LOCATION_ID was not provided.')
      process.exit(1)
    }
    LOCATION_ID = props[0].id
    console.log(`   Auto-selected property: ${props[0].property_name || LOCATION_ID} (${LOCATION_ID})\n`)
  }

  // 1. Blocks, Floors & Units
  console.log('1) Seeding Blocks, Floors & Units...')
  const propDetail = await api('GET', `/properties/${LOCATION_ID}`).catch(() => ({ data: {} }))
  const existingBlocks = propDetail?.data?.blocks || []
  const existingUnits = new Set()
  for (const b of existingBlocks) {
    for (const f of b.floors || []) {
      for (const u of f.units || []) existingUnits.add(norm(u.unit_number))
    }
  }

  for (const spec of BLOCKS) {
    let block = existingBlocks.find((b) => spec.aliases.includes(norm(b.block_name)))
    if (!block) {
      try {
        const res = await api('POST', `/properties/${LOCATION_ID}/blocks`, {
          block_name: spec.block_name,
          total_floors: spec.floors,
          units_per_floor: spec.units_per_floor,
          prefix: spec.prefix,
        })
        block = res.data
        logOk(`Block ${spec.block_name}`)
      } catch (err) {
        logErr(`Block ${spec.block_name}`, err)
        continue
      }
    } else {
      logSkip(`Block ${block.block_name} already exists`)
    }

    const floorsByNum = new Map((block.floors || []).map((f) => [Number(f.floor_number), f]))
    for (let fl = 1; fl <= spec.floors; fl++) {
      if (!floorsByNum.has(fl)) {
        try {
          const fRes = await api('POST', `/properties/blocks/${block.id}/floors`, {
            floor_number: fl,
            floor_name: `Floor ${fl}`,
          })
          floorsByNum.set(fl, fRes.data)
        } catch (err) {
          logErr(`${spec.block_name} Floor ${fl}`, err)
        }
      }
    }

    if (spec.explicitUnits) {
      const floor1 = floorsByNum.get(1)
      if (floor1) {
        for (const u of spec.explicitUnits) {
          if (existingUnits.has(norm(u.unit_number))) {
            logSkip(`Unit ${u.unit_number} already exists`)
            continue
          }
          try {
            await api('POST', `/properties/floors/${floor1.id}/units`, u)
            existingUnits.add(norm(u.unit_number))
            logOk(`Unit ${u.unit_number} (${u.unit_type})`)
          } catch (err) {
            logErr(`Unit ${u.unit_number}`, err)
          }
        }
      }
      continue
    }

    const queue = []
    for (const [uType, count] of Object.entries(spec.counts)) {
      for (let i = 0; i < count; i++) queue.push(uType)
    }

    let createdCount = 0
    let idx = 0
    for (let fl = 1; fl <= spec.floors && idx < queue.length; fl++) {
      const floor = floorsByNum.get(fl)
      if (!floor) continue
      const onFloor = (floor.units || []).length
      for (let slot = onFloor + 1; slot <= spec.units_per_floor && idx < queue.length; slot++) {
        const unitNumber = `${spec.prefix}${fl}${String(slot).padStart(2, '0')}`
        const uType = queue[idx++]
        if (existingUnits.has(norm(unitNumber))) continue
        try {
          await api('POST', `/properties/floors/${floor.id}/units`, {
            unit_number: unitNumber,
            unit_type: uType,
          })
          existingUnits.add(norm(unitNumber))
          createdCount++
        } catch (err) {
          logErr(`Unit ${unitNumber}`, err)
        }
      }
    }
    logOk(`${spec.block_name}: ${createdCount} new units created`)
  }

  // 2. Amenities
  console.log('\n2) Seeding Amenities & Attaching to Property...')
  const existingAmenities = unwrapList(await api('GET', '/amenities').catch(() => ({ data: [] })))
  const amenityByName = new Map(existingAmenities.map((a) => [norm(a.name), a]))

  const propertyAmenityIds = new Set()
  const propAmenitiesRes = await api('GET', `/properties/${LOCATION_ID}/amenities`).catch(() => ({ data: [] }))
  for (const pa of unwrapList(propAmenitiesRes)) {
    const id = pa.amenityId || pa.id
    if (id) propertyAmenityIds.add(id)
  }

  for (const am of AMENITIES) {
    let record = amenityByName.get(norm(am.name))
    if (!record) {
      try {
        const res = await api('POST', '/amenities', { name: am.name, description: am.description, isActive: true })
        record = res.data
        amenityByName.set(norm(am.name), record)
        logOk(`Amenity ${am.name}`)
      } catch (err) {
        logErr(`Amenity ${am.name}`, err)
        continue
      }
    } else {
      logSkip(`Amenity ${am.name} already exists`)
    }
    if (record?.id) propertyAmenityIds.add(record.id)
  }

  try {
    await api('PUT', `/properties/${LOCATION_ID}/amenities`, {
      amenities: [...propertyAmenityIds].map((amenityId) => ({ amenityId })),
    })
    logOk(`Attached ${propertyAmenityIds.size} amenities to property`)
  } catch (err) {
    logErr('Attach property amenities', err)
  }

  // 3. Bookable Venues
  console.log('\n3) Seeding Bookable Venues...')
  const existingVenues = unwrapList(await api('GET', `/location/${LOCATION_ID}/venues`).catch(() => ({ data: [] })))
  const venueNames = new Set(existingVenues.map((v) => norm(v.name)))
  for (const v of VENUES) {
    if (venueNames.has(norm(v.name))) {
      logSkip(`Venue ${v.name} already exists`)
      continue
    }
    try {
      await api('POST', `/location/${LOCATION_ID}/venues`, v)
      logOk(`Venue ${v.name}`)
    } catch (err) {
      logErr(`Venue ${v.name}`, err)
    }
  }

  console.log(`\n✅ Done! OK: ${stats.ok} | Skipped: ${stats.skipped} | Failed: ${stats.failed}\n`)
}

main().catch((err) => {
  console.error('\n❌ Fatal error:', err)
  process.exit(1)
})
