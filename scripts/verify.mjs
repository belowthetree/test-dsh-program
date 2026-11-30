/**
 * Static audit of the shipped bundle.
 *
 * Checks what a test cannot: that the manifest and patch agree with the package,
 * that `files` covers every runtime import, that the generated browser artifact
 * matches its sources, that both client dictionaries carry the same keys, that the
 * stylesheet uses only theme tokens for color, and that the icon is a usable image.
 * @module test-dsh-program/scripts/verify
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { en, zh } from '../src/client/locales.js'
import { DEFAULTS } from '../src/host/config.js'
import { renderClient } from './client-bundle.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const failures = []

/**
 * Record a failed check.
 * @param message - what failed.
 */
function fail(message) {
  failures.push(message)
}

/**
 * Read one package file.
 * @param relativePath - path relative to the package root.
 * @returns the file text.
 */
async function read(relativePath) {
  return readFile(join(root, relativePath), 'utf8')
}

/**
 * Collect every JavaScript file under a directory.
 * @param directory - absolute directory.
 * @returns absolute file paths.
 */
async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...await walk(path))
    else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) files.push(path)
  }
  return files
}

/**
 * Report whether a `files` entry covers a package-relative path.
 * @param entry - one `files` pattern.
 * @param path - package-relative path.
 * @returns whether the pattern covers the path.
 */
function covers(entry, path) {
  if (entry.endsWith('/**')) return path === entry.slice(0, -3) || path.startsWith(entry.slice(0, -2))
  if (entry.includes('*')) {
    const [head, tail] = entry.split('*')
    return path.startsWith(head) && path.endsWith(tail.replace(/^\//, ''))
  }
  return path === entry || path.startsWith(`${entry}/`)
}

/**
 * Collect the keys of a nested dictionary.
 * @param value - dictionary or leaf.
 * @param prefix - key path accumulated so far.
 * @returns dotted key paths.
 */
function keyPaths(value, prefix = '') {
  if (typeof value !== 'object' || value === null) return [prefix]
  return Object.entries(value).flatMap(([key, child]) => keyPaths(child, prefix.length === 0 ? key : `${prefix}.${key}`))
}

const manifest = JSON.parse(await read('package.json'))

// The patch and manifest must name the same package.
if (manifest.name !== 'test-dsh-program') fail(`package name is ${manifest.name}, expected test-dsh-program`)
if (manifest.type !== 'module') fail('package.json must set "type": "module"')
if (manifest.exports?.['./client'] !== './client.js') fail('exports must expose "./client" for the browser half')
if (manifest.exports?.['./icon'] !== './icon.svg') fail('exports must expose "./icon"')
if (manifest.exports?.['./locale/*.json'] !== './locale/*.json') fail('exports must expose "./locale/*.json"')
if (manifest.dsh?.bundle?.patch !== './cordis.patch.yml') fail('dsh.bundle.patch must point at ./cordis.patch.yml')
if (manifest.dsh?.client?.platform !== 'web') fail('dsh.client.platform must be "web"')
// The Host half imports only packages DSH ships, so the manifest declares no
// install dependency and no peer edge that could block installation.
for (const section of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
  const declared = manifest[section]
  if (declared !== undefined && Object.keys(declared).length > 0) {
    fail(`${section} must stay empty; DSH-shipped packages resolve from the installation`)
  }
}

const patch = await read('cordis.patch.yml')
if (!patch.includes('- insert:')) fail('cordis.patch.yml must insert a row')
if (!patch.includes('id: test-dsh-program')) fail('cordis.patch.yml row id must be test-dsh-program')
if (!patch.includes('name: test-dsh-program')) fail('cordis.patch.yml row name must be test-dsh-program')

// Every relative runtime import must ship.
const runtimeFiles = [join(root, 'index.js'), ...await walk(join(root, 'src', 'host'))]
const importPattern = /(?:from\s+|import\s*\(\s*)'(\.{1,2}\/[^']+)'/g
for (const file of runtimeFiles) {
  const text = await readFile(file, 'utf8')
  for (const match of text.matchAll(importPattern)) {
    const resolved = relative(root, join(dirname(file), match[1])).replaceAll('\\', '/')
    if (!manifest.files.some(entry => covers(entry, resolved))) {
      fail(`files does not cover runtime import ${resolved} (from ${relative(root, file)})`)
    }
  }
}

// Client sources stay import-free, and every export uses the form the build inlines.
for (const source of ['src/client/state.js', 'src/client/locales.js', 'src/client/ui.js']) {
  const text = await read(source)
  if (/^\s*import\s/m.test(text)) fail(`${source} must not import`)
  for (const line of text.split('\n')) {
    if (/^export\s/.test(line) && !/^export\s+(?:async\s+)?(?:function|const|let|class)\s/.test(line)) {
      fail(`${source}: unsupported export form: ${line.trim()}`)
    }
  }
}

// The shipped artifact must match its sources.
const expected = await renderClient(root)
let shipped = ''
try {
  shipped = await read('client.js')
} catch (error) {
  fail(`client.js is missing; run npm run build (${error.code ?? error.message})`)
}
if (shipped.length > 0 && shipped !== expected) fail('client.js is stale; run npm run build')
for (const needle of [
  'ctx.miniProgramRegistry.register({',
  "name: 'miniProgram.icons', key: BUSINESS_ID",
  "name: 'miniProgram.content', key: BUSINESS_ID",
]) {
  if (!expected.includes(needle)) fail(`generated client.js must register the roster, glyph, and content under one id: missing ${needle}`)
}

// Both languages must carry the same copy surface.
const enKeys = keyPaths(en).sort()
const zhKeys = keyPaths(zh).sort()
if (enKeys.join('|') !== zhKeys.join('|')) fail('en and zh dictionaries do not carry the same keys')
const errorKeys = enKeys.filter(key => key.startsWith('error.'))
for (const code of ['cityNotFound', 'missingApiKey', 'invalidApiKey', 'rateLimited', 'upstreamTimeout', 'upstreamUnavailable', 'upstreamError', 'invalidResponse', 'forbidden', 'methodNotAllowed', 'network', 'unknown']) {
  if (!errorKeys.includes(`error.${code}`)) fail(`dictionary is missing error.${code}`)
}

const metaEn = JSON.parse(await read('locale/en.json'))
const metaZh = JSON.parse(await read('locale/zh.json'))
for (const [locale, meta] of [['en', metaEn], ['zh', metaZh]]) {
  if (typeof meta.meta?.title !== 'string' || meta.meta.title.length === 0) fail(`locale/${locale}.json lacks meta.title`)
  if (typeof meta.meta?.description !== 'string' || meta.meta.description.length === 0) fail(`locale/${locale}.json lacks meta.description`)
  if (meta.meta?.detail !== 'docs/DETAIL.md') fail(`locale/${locale}.json must name docs/DETAIL.md as meta.detail`)
}
try {
  await stat(join(root, metaEn.meta.detail))
} catch {
  fail(`meta.detail names a missing file: ${metaEn.meta.detail}`)
}

// Only theme tokens may carry color.
const ui = await read('src/client/ui.js')
const stylesStart = ui.indexOf('export const STYLES')
const openTick = ui.indexOf('`', stylesStart)
const styles = ui.slice(openTick + 1, ui.indexOf('`', openTick + 1))

/**
 * Split a stylesheet into selector-to-declarations entries.
 * @param css - the stylesheet text.
 * @returns one body per selector, concatenated when a selector repeats.
 */
function parseRules(css) {
  const rules = new Map()
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const selector of match[1].split(',').map(entry => entry.trim()).filter(Boolean)) {
      rules.set(selector, `${rules.get(selector) ?? ''}${match[2]}`)
    }
  }
  return rules
}

const rules = parseRules(styles)

for (const pattern of [/#[0-9a-f]{3,8}\b/i, /\b(?:rgba?|hsla?)\(/i]) {
  if (pattern.test(styles)) fail(`stylesheet uses a literal color: ${pattern}`)
}
for (const name of ['white', 'black', 'red', 'green', 'blue', 'gray', 'grey']) {
  if (new RegExp(`:\\s*${name}\\b`, 'i').test(styles)) fail(`stylesheet uses the literal color ${name}`)
}
if (!styles.includes('var(--dsw-alias-')) fail('stylesheet must use theme tokens')

// UI weight ceiling: the design rules cap type weight at 500.
for (const match of styles.matchAll(/font-weight:\s*([^;}]+)/gi)) {
  const value = match[1].trim()
  const numeric = /^\d+$/.test(value) ? Number(value) : undefined
  if (value === 'bold' || (numeric !== undefined && numeric > 500)) {
    fail(`stylesheet uses font-weight ${value}; the ceiling is 500`)
  }
}

// 390px phone: long unbroken city and provider text must wrap inside the card
// instead of widening the dialog. Hiding the overflow is not an acceptable fix.
const SHRINKABLE = [
  '.tdp-weather',
  '.tdp-field',
  '.tdp-controls',
  '.tdp-status',
  '.tdp-error',
  '.tdp-result',
  '.tdp-headline',
  '.tdp-meta',
  '.tdp-meta-row',
]
const WRAPPING = [
  '.tdp-place',
  '.tdp-description',
  '.tdp-meta-value',
  '.tdp-meta-label',
  '.tdp-source',
  '.tdp-hint',
  '.tdp-error-text',
  '.tdp-error-detail',
]
for (const selector of SHRINKABLE) {
  const body = rules.get(selector)
  if (body === undefined) fail(`stylesheet is missing the ${selector} rule`)
  else if (!/min-width:\s*0\b/.test(body)) fail(`${selector} must set min-width: 0 so long content can shrink`)
}
for (const selector of WRAPPING) {
  const body = rules.get(selector)
  if (body === undefined) fail(`stylesheet is missing the ${selector} rule`)
  else if (!/min-width:\s*0\b/.test(body)) fail(`${selector} must set min-width: 0`)
  if (!/overflow-wrap:\s*anywhere\b/.test(body)) fail(`${selector} must use overflow-wrap: anywhere for unbroken text`)
}
if (/overflow-x\s*:/i.test(styles)) fail('the stylesheet must not clip horizontal overflow; long text has to wrap')
if (!/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/.test(rules.get('.tdp-meta') ?? '')) {
  fail('.tdp-meta columns must use minmax(0, 1fr) so both tracks can shrink')
}

// The icon must be a self-contained image of the declared size.
const icon = await read('icon.svg')
if (!icon.trimStart().startsWith('<svg')) fail('icon.svg must start with an <svg> element')
if (!/viewBox="0 0 36 36"/.test(icon)) fail('icon.svg must use viewBox="0 0 36 36"')
for (const banned of ['<script', '<style', '<text', '<image', 'foreignObject', 'onload', 'onclick']) {
  if (icon.includes(banned)) fail(`icon.svg must not contain ${banned}`)
}
if (Buffer.byteLength(icon) > 256 * 1024) fail('icon.svg exceeds the 256 KiB icon limit')

// A production default must address a real HTTPS service.
if (!DEFAULTS.endpoint.startsWith('https://')) fail('the default endpoint must use HTTPS')

if (failures.length > 0) {
  process.stderr.write(`bundle audit failed:\n${failures.map(message => `  - ${message}`).join('\n')}\n`)
  process.exit(1)
}
process.stdout.write('bundle audit passed\n')
