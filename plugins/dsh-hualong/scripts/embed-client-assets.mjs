import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const data = async (name, mime) => 'data:' + mime + ';base64,' + (await readFile(path.join(root, name))).toString('base64')
const icons = {}
for (const name of ['check', 'eye', 'eye-slash', 'info', 'arrow-square-out', 'copy', 'lock-key', 'shield-check', 'arrow-clockwise', 'trash', 'warning-circle', 'caret-right', 'x']) {
  icons[name] = await data('assets/icons/' + name + '.svg', 'image/svg+xml')
}
const values = {
  dark: await data('assets/hualong-dark.png', 'image/png'),
  light: await data('assets/hualong-light.png', 'image/png'),
  icons,
}
const css = await readFile(path.join(root, 'src/client.css'), 'utf8')
const file = path.join(root, 'src/client.mjs')
let source = await readFile(file, 'utf8')
const view = await readFile(path.join(root, 'scripts/client-view.inc'), 'utf8')
const viewStart = source.indexOf('    function Icon(')
if (viewStart < 0) throw new Error('Missing UI view marker')
source = source.slice(0, viewStart) + view
const start = '    // BEGIN EMBEDDED UI ASSETS'
const end = '    // END EMBEDDED UI ASSETS'
const a = source.indexOf(start), b = source.indexOf(end)
if (a < 0 || b < 0) throw new Error('Missing UI asset markers')
const block = start + '\n    const BRAND = ' + JSON.stringify(values) + '\n    const UI_CSS = ' + JSON.stringify(css) + '\n' + end
await writeFile(file, source.slice(0, a) + block + source.slice(b + end.length))
console.log('Embedded original HuaLong logos, Phosphor icons, and scoped styles.')
