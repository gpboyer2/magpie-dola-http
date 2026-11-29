/**
 * 凭据保管。
 *
 * 为什么要把 Cookie 存下来：上游的登录态在客户端/浏览器里，用户一退出、
 * 或者干脆没装客户端，就什么都读不到。所以导入时把 Cookie 复制一份留在
 * 插件自己的目录里，此后与客户端无关——客户端退出、切号、卸载都不影响
 * 已经导入的账号。
 *
 * 存储用 DPAPI 加密（Windows），或本地 key + AES-256-GCM（其他平台），不落明文。
 * 非 Windows 的 key 单独存一个 600 权限的文件：能挡住同机其他用户和误拷，
 * 挡不住同一用户下运行的恶意程序（Windows 的 DPAPI 也挡不住），别指望它更强。
 *
 * ── 与「豆包工作」旧版隔离 ───────────────────────────────────────────────
 * 改造前这个插件和豆包工作插件共用同一个目录与同一把 key，导致：
 *   · listAccounts() 会把对方账号当成自己的列出来（实测串号）；
 *   · 两边 uid 若相同会互相覆盖同一个 .bin；
 *   · key 是单点，一方重建就解不开另一方的全部凭据；
 *   · 卸载/清理豆包插件会连带把 Dola 的凭据一起删掉。
 *
 * 现在本插件只用自己的 vaultRoot()（~/.config/magpie-dola-work-auth/vault）
 * 与自己的 key。旧目录只在 loadAccount 找不到账号时「只读迁移」一次：
 * 用旧 key 解开 → 用新 key 重新加密写进新目录，再把这一份从旧目录移走；
 * 旧 key 与豆包工作的账号一律不动。
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { unprotect } from './dpapi.mjs'
import { spawn } from 'node:child_process'
import { BRAND } from './brand.mjs'

/** 各平台放配置的根目录（不含产品名） */
function configBase() {
  if (process.platform === 'win32') {
    return process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  }
  return process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
}

/** 本插件自己的保管库根目录 */
export function vaultRoot() {
  if (process.env[BRAND.vaultEnv]) return process.env[BRAND.vaultEnv]
  return join(configBase(), BRAND.vaultDir, 'vault')
}

/** 改造前与豆包工作共用的旧目录（只读，用于一次性迁移） */
export function legacyVaultRoot() {
  if (process.env[BRAND.legacyVaultEnv]) return process.env[BRAND.legacyVaultEnv]
  return join(configBase(), BRAND.legacyVaultDir, 'vault')
}

/** 本地 key 文件（非 Windows）。和保管库放一起，权限 600。 */
function keyFileAt(root) {
  return join(dirname(root), 'vault.key')
}

/** AES-GCM 密文的开头，用来和早期版本落的明文区分 */
const SEALED_MAGIC = Buffer.from('DBWK1\0', 'binary')

async function protect(plain, key) {
  if (process.platform === 'win32') return dpapiProtect(plain)
  return sealWith(key, plain)
}

async function unprotectWith(raw, key) {
  if (process.platform === 'win32') return unprotect(raw)
  return unsealWith(key, raw)
}

/** 读某个目录的 key；不存在返回 null（迁移时不能顺手给旧目录造一把新 key） */
async function readKeyAt(root) {
  try {
    const key = await readFile(keyFileAt(root))
    if (key.length === 32) return key
  } catch { /* 没生成过 */ }
  return null
}

/** 读本地 key，没有就生成一个（0600）。只用于本插件的新目录。 */
async function ensureKeyAt(root) {
  const file = keyFileAt(root)
  const existing = await readKeyAt(root)
  if (existing) return existing
  const key = randomBytes(32)
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  // 并发时可能已有人写好，用 'wx' 让第二名失败后重读
  try {
    await writeFile(file, key, { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const again = await readFile(file)
    if (again.length === 32) return again
    throw new Error('保管库的 key 文件损坏，请重新登录一次让插件重建。')
  }
  try { await chmod(file, 0o600) } catch { /* 已经 600 了 */ }
  return key
}

function localKey() {
  return ensureKeyAt(vaultRoot())
}

/** AES-256-GCM 加密：magic | iv(12) | tag(16) | 密文 */
async function sealWith(key, plain) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([SEALED_MAGIC, iv, cipher.getAuthTag(), body])
}

/** 解封；不是本插件的新格式返回 null，交给调用方按旧明文处理 */
async function unsealWith(key, raw) {
  if (!key) return null
  if (raw.length < SEALED_MAGIC.length + 28) return null
  if (!raw.subarray(0, SEALED_MAGIC.length).equals(SEALED_MAGIC)) return null
  const iv = raw.subarray(SEALED_MAGIC.length, SEALED_MAGIC.length + 12)
  const tag = raw.subarray(SEALED_MAGIC.length + 12, SEALED_MAGIC.length + 28)
  const body = raw.subarray(SEALED_MAGIC.length + 28)
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(body), decipher.final()])
}

/** 兼容旧调用：用本插件当前 key 加密/解密（测试与 _internal 用） */
async function seal(plain) {
  return sealWith(await localKey(), plain)
}
async function unseal(raw) {
  return unsealWith(await localKey(), raw)
}

const PROTECT_SCRIPT = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class DpapiProt {
  [StructLayout(LayoutKind.Sequential)]
  struct DATA_BLOB { public int cbData; public IntPtr pbData; }
  [DllImport("crypt32.dll", SetLastError = true)]
  static extern bool CryptProtectData(ref DATA_BLOB pDataIn, string desc, IntPtr entropy,
    IntPtr reserved, IntPtr prompt, int flags, ref DATA_BLOB pDataOut);
  public static byte[] Protect(byte[] data) {
    DATA_BLOB inB = new DATA_BLOB(); DATA_BLOB outB = new DATA_BLOB();
    inB.cbData = data.Length; inB.pbData = Marshal.AllocHGlobal(data.Length);
    Marshal.Copy(data, 0, inB.pbData, data.Length);
    try {
      if (!CryptProtectData(ref inB, "dola-work", IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 0, ref outB))
        throw new Exception("CryptProtectData failed: " + Marshal.GetLastWin32Error());
      byte[] r = new byte[outB.cbData]; Marshal.Copy(outB.pbData, r, 0, outB.cbData); return r;
    } finally {
      if (inB.pbData != IntPtr.Zero) Marshal.FreeHGlobal(inB.pbData);
      if (outB.pbData != IntPtr.Zero) Marshal.FreeHGlobal(outB.pbData);
    }
  }
}
'@
$b64 = [Console]::In.ReadToEnd().Trim()
$raw = [Convert]::FromBase64String($b64)
[Console]::Out.Write([Convert]::ToBase64String([DpapiProt]::Protect($raw)))
`

function dpapiProtect(plain) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PROTECT_SCRIPT], {
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    })
    const out = []
    const err = []
    child.stdout.on('data', (c) => out.push(c))
    child.stderr.on('data', (c) => err.push(c))
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`DPAPI 加密失败：${Buffer.concat(err).toString('utf8').slice(0, 300)}`))
      resolve(Buffer.from(Buffer.concat(out).toString('utf8').trim(), 'base64'))
    })
    child.stdin.end(plain.toString('base64'))
  })
}

/** 账号在保管库里的文件名：用 uid，避免 Cookie 内容出现在路径上 */
function fileForAt(root, uid) {
  const safe = String(uid).replace(/[^A-Za-z0-9_-]/g, '_')
  return join(root, `${safe}.bin`)
}
function fileFor(uid) {
  return fileForAt(vaultRoot(), uid)
}

/** 从指定目录读一个账号；解不开/不存在都抛错，由调用方决定 */
async function readAccountAt(root, uid, key) {
  const raw = await readFile(fileForAt(root, uid))
  const plain = await unprotectWith(raw, key)
  const payload = JSON.parse((plain ?? raw).toString('utf8'))
  if (!payload?.uid || !Array.isArray(payload.cookies)) throw new Error('保管库里的账号记录已损坏。')
  return payload
}

/** 保存一个账号的 Cookie 与设备标识（永远写进本插件自己的目录） */
export async function saveAccount(account) {
  const payload = {
    version: 1,
    uid: String(account.uid),
    name: account.name ?? '',
    profile: account.profile ?? '',
    userDataDir: account.userDataDir ?? '',
    clientInfo: account.clientInfo ?? {},
    clientVersion: account.clientVersion ?? '',
    bot: account.bot ?? '',
    cookies: account.cookies.map((c) => ({
      name: c.name, value: c.value, domain: c.domain, path: c.path || '/',
      expires: c.expires || 0, secure: Boolean(c.secure), httpOnly: Boolean(c.httpOnly),
    })),
    savedAt: Date.now(),
  }
  const plain = Buffer.from(JSON.stringify(payload), 'utf8')
  const sealed = await protect(plain, await localKey())
  const file = fileFor(account.uid)
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.${randomBytes(6).toString('hex')}.part`
  await writeFile(temp, sealed, { mode: 0o600, flag: 'wx' })
  await rename(temp, file)
  try { await chmod(file, 0o600) } catch { /* Windows 上无所谓 */ }
  return { uid: payload.uid, file }
}

/**
 * 把旧共享目录里的一个账号迁移到本插件自己的目录（只读旧目录，不删不改）。
 * 只迁移调用方明确点名的 uid；解不开（不是本插件的账号）就返回 null，绝不猜测归属。
 * 幂等：新目录已有该账号时直接返回它。
 */
export async function migrateFromLegacy(uid) {
  const legacy = legacyVaultRoot()
  if (legacy === vaultRoot()) return null // 用户把两个 env 设成了同一处，不做无意义的迁移
  const already = await readKeyAt(vaultRoot())
  if (already) {
    try {
      return await readAccountAt(vaultRoot(), uid, already)
    } catch { /* 新目录还没有，继续往旧目录找 */ }
  }
  let payload
  try {
    payload = await readAccountAt(legacy, uid, await readKeyAt(legacy))
  } catch {
    return null // 旧目录没有这个账号，或旧 key 解不开 → 不是本插件的，别动
  }
  if (String(payload.uid) !== String(uid)) return null
  await saveAccount(payload)
  // 迁移成功：把源文件从旧目录移走，免得豆包插件那边仍把 Dola 的账号列出来。
  // 只删这一个 uid，旧 key 和豆包的账号原样保留；删不掉也不影响本插件使用。
  try { await unlink(fileForAt(legacy, uid)) } catch { /* 只读目录等，忽略 */ }
  return payload
}

/** 读回一个账号：先读自己的目录，没有就尝试从旧共享目录迁移一次 */
export async function loadAccount(uid) {
  try {
    return await readAccountAt(vaultRoot(), uid, await localKey())
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    const migrated = await migrateFromLegacy(uid)
    if (migrated) return migrated
    throw error
  }
}

export async function removeAccount(uid) {
  try { await unlink(fileFor(uid)); return true }
  catch (error) { if (error.code === 'ENOENT') return false; throw error }
}

/** 列出本插件保管库里的账号（只读新目录，不会再列出豆包工作的账号） */
export async function listAccounts() {
  const dir = vaultRoot()
  const { readdir } = await import('node:fs/promises')
  let names
  try { names = await readdir(dir) }
  catch { return [] }
  const out = []
  for (const name of names) {
    if (!name.endsWith('.bin')) continue
    try {
      const account = await readAccountAt(dir, name.slice(0, -4), await localKey())
      out.push({
        uid: account.uid, name: account.name, profile: account.profile,
        savedAt: account.savedAt, cookieCount: account.cookies.length,
      })
    } catch { /* 解不开的跳过 */ }
  }
  return out
}

export const _internal = {
  fileFor,
  fileForAt,
  keyFile: () => keyFileAt(vaultRoot()),
  legacyKeyFile: () => keyFileAt(legacyVaultRoot()),
  localKey,
  readKeyAt,
  protect,
  seal,
  unseal,
  sealWith,
  unsealWith,
}
