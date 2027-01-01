import fs from 'node:fs'
import path from 'node:path'

// Standard IEEE 802.3 CRC-32 table
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

export interface ZipEntryInput {
  name: string
  data: Uint8Array
}

/**
 * Pure TypeScript zero-dependency ZIP archive builder (STORE method).
 * Works identically on macOS, Linux, Windows, and slim Docker images without any external `zip` binary.
 */
export function buildZipBuffer(entries: ZipEntryInput[]): Uint8Array {
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = new TextEncoder().encode(entry.name.replace(/\\/g, '/'))
    const data = entry.data
    const crc = crc32(data)
    const size = data.length

    // Local file header (30 bytes + filename)
    const local = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true) // Local file header signature
    lv.setUint16(4, 20, true) // Version needed to extract (2.0)
    lv.setUint16(6, 0x0800, true) // UTF-8 filename flag
    lv.setUint16(8, 0, true) // Compression method: 0 (STORE)
    lv.setUint16(10, 0, true) // Mod time
    lv.setUint16(12, 0, true) // Mod date
    lv.setUint32(14, crc, true)
    lv.setUint32(18, size, true) // Compressed size
    lv.setUint32(22, size, true) // Uncompressed size
    lv.setUint16(26, nameBytes.length, true)
    lv.setUint16(28, 0, true) // Extra field length
    local.set(nameBytes, 30)

    localParts.push(local, data)

    // Central directory header (46 bytes + filename)
    const central = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true) // Central directory signature
    cv.setUint16(4, 20, true) // Version made by
    cv.setUint16(6, 20, true) // Version needed
    cv.setUint16(8, 0x0800, true) // UTF-8 flag
    cv.setUint16(10, 0, true) // Compression method: STORE
    cv.setUint16(12, 0, true) // Mod time
    cv.setUint16(14, 0, true) // Mod date
    cv.setUint32(16, crc, true)
    cv.setUint32(20, size, true)
    cv.setUint32(24, size, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint16(30, 0, true) // Extra field length
    cv.setUint16(32, 0, true) // Comment length
    cv.setUint16(34, 0, true) // Disk number start
    cv.setUint16(36, 0, true) // Internal file attributes
    cv.setUint32(38, 0, true) // External file attributes
    cv.setUint32(42, offset, true) // Relative offset of local header
    central.set(nameBytes, 46)

    centralParts.push(central)
    offset += local.length + data.length
  }

  let centralSize = 0
  for (const part of centralParts) centralSize += part.length

  // End of central directory record (22 bytes)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true) // EOCD signature
  ev.setUint16(4, 0, true) // Disk number
  ev.setUint16(6, 0, true) // Start disk
  ev.setUint16(8, entries.length, true) // Entries on disk
  ev.setUint16(10, entries.length, true) // Total entries
  ev.setUint32(12, centralSize, true) // Size of central directory
  ev.setUint32(16, offset, true) // Offset of central directory
  ev.setUint16(20, 0, true) // Comment length

  const totalLen = offset + centralSize + eocd.length
  const out = new Uint8Array(totalLen)
  let pos = 0
  for (const part of localParts) {
    out.set(part, pos)
    pos += part.length
  }
  for (const part of centralParts) {
    out.set(part, pos)
    pos += part.length
  }
  out.set(eocd, pos)
  return out
}

const EXCLUDED_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'README.md'])

export function buildZipFromDirectory(dirPath: string, rootFolderName = 'echolab-companion'): Uint8Array {
  const entries: ZipEntryInput[] = []

  function walk(currentDir: string, relPrefix: string) {
    const items = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    for (const item of items) {
      if (EXCLUDED_NAMES.has(item.name) || item.name.startsWith('.')) continue
      const fullPath = path.join(currentDir, item.name)
      const relPath = relPrefix ? `${relPrefix}/${item.name}` : item.name
      if (item.isDirectory()) {
        walk(fullPath, relPath)
      } else if (item.isFile()) {
        const buf = fs.readFileSync(fullPath)
        entries.push({
          name: rootFolderName ? `${rootFolderName}/${relPath}` : relPath,
          data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
        })
      }
    }
  }

  walk(dirPath, '')
  return buildZipBuffer(entries)
}
