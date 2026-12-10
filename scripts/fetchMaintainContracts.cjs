'use strict'

/**
 * Snapshot Trimble's published Unity Maintain & Permit OpenAPI documents into
 * test/contracts/maintain/ so contract tests can run offline.
 *
 * Trimble publishes one OpenAPI document per controller. Each controller's docs
 * page embeds the document's download URL, so this script reads the page list,
 * then each page, then the document it points to.
 *
 * Usage:
 *   node scripts/fetchMaintainContracts.cjs gis            # one area
 *   node scripts/fetchMaintainContracts.cjs gis general    # several areas
 *   node scripts/fetchMaintainContracts.cjs gis-map-service
 *
 * An argument matches a controller slug exactly or as its area prefix
 * (ams, general, gis, pll).
 */

const fs = require('node:fs')
const path = require('node:path')

const DOCS_ROOT = 'https://developer.trimble.com/docs/unity-maintain-permit/reference/openapi/controllers/'
const OUTPUT_DIR = path.join(__dirname, '..', 'test', 'contracts', 'maintain')
const REQUEST_TIMEOUT = 30000
const CONCURRENCY = 4

async function fetchText (url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT) })
  if (!response.ok) {
    throw new Error(`GET ${url} returned ${response.status}`)
  }
  return response.text()
}

async function listControllers () {
  // Every controller page links to every other one, so any page gives the full list.
  const html = await fetchText(DOCS_ROOT + 'gis-map-service/')
  const slugs = [...html.matchAll(/controllers\/([a-z0-9-]+)\//g)].map(match => match[1])
  return [...new Set(slugs)].sort()
}

function selectControllers (allSlugs, filters) {
  if (filters.length === 0) {
    throw new Error('Name at least one area (ams, general, gis, pll) or controller slug.')
  }
  return allSlugs.filter(slug =>
    filters.some(filter => slug === filter || slug.startsWith(filter + '-'))
  )
}

async function fetchContract (slug, capturedOn) {
  const pageUrl = DOCS_ROOT + slug + '/'
  const html = await fetchText(pageUrl)
  const specUrlMatch = html.match(/"url":\s*"(https:\/\/[^"]+)"/)
  if (!specUrlMatch) {
    throw new Error(`No OpenAPI document URL found on ${pageUrl}`)
  }

  const document = JSON.parse(await fetchText(specUrlMatch[1]))
  document.info = { ...document.info, 'x-source': pageUrl, 'x-captured': capturedOn }

  const outputFile = path.join(OUTPUT_DIR, slug + '.openapi.json')
  fs.writeFileSync(outputFile, JSON.stringify(document, null, 2) + '\n')
  return { slug, operations: Object.keys(document.paths ?? {}).length }
}

async function main () {
  const filters = process.argv.slice(2)
  const capturedOn = new Date().toISOString().slice(0, 10)
  const slugs = selectControllers(await listControllers(), filters)
  if (slugs.length === 0) {
    throw new Error(`No controllers match: ${filters.join(', ')}`)
  }

  fs.mkdirSync(OUTPUT_DIR, { recursive: true })

  for (let index = 0; index < slugs.length; index += CONCURRENCY) {
    const batch = slugs.slice(index, index + CONCURRENCY)
    const results = await Promise.all(batch.map(slug => fetchContract(slug, capturedOn)))
    for (const { slug, operations } of results) {
      console.log(`${slug}: ${operations} operations`)
    }
  }
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
