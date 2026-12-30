// download.js : le site télécharge avec SES cookies, les bots ne reçoivent que le fichier
import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import { execFile } from 'child_process'
import { promisify } from 'util'

const run = promisify(execFile)
const SECRET = '/etc/secrets/cookies.txt'   // Secret File de Render
const BIN = process.env.YTDLP || path.join(os.tmpdir(), 'yt-dlp')
const HOSTS = ['youtube.com', 'youtu.be', 'pinterest.com', 'pin.it']
const PER_HOUR = 15      // téléchargements par numéro
const PARALLEL = 2       // en même temps sur tout le serveur
const hits = new Map()
let active = 0, installing = null

// télécharge yt-dlp au premier usage
function ensureBin() {
    if (fs.existsSync(BIN)) return Promise.resolve()
    installing ||= (async () => {
        const r = await fetch('https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux')
        if (!r.ok) throw new Error('yt-dlp introuvable : ' + r.status)
        fs.writeFileSync(BIN + '.part', Buffer.from(await r.arrayBuffer()), { mode: 0o755 })
        fs.renameSync(BIN + '.part', BIN)
    })().finally(() => { installing = null })
    return installing
}

// lien autorisé, ou recherche YouTube
function target(q) {
    if (!/^https?:\/\//i.test(q)) return `ytsearch1:${q}`
    try {
        const host = new URL(q).hostname
        return HOSTS.some((h) => host === h || host.endsWith('.' + h)) ? q : null
    } catch { return null }
}

export function downloadRoute(app, botKey, digits) {
    app.post('/api/download', async (req, res) => {
        const number = digits(req.body?.number)
        const key = Buffer.from(String(req.body?.key || ''))
        const good = Buffer.from(botKey(number))
        if (number.length < 8 || key.length !== good.length || !crypto.timingSafeEqual(key, good)) return res.status(403).json({ error: 'Accès refusé.' })

        const url = target(String(req.body?.q || '').trim().slice(0, 300))
        if (!req.body?.q || !url) return res.status(400).json({ error: 'Envoie un titre ou un lien YouTube ou Pinterest.' })

        const recent = (hits.get(number) || []).filter((t) => Date.now() - t < 3600000)
        if (recent.length >= PER_HOUR) return res.status(429).json({ error: 'Limite atteinte, réessaie dans une heure.' })
        if (active >= PARALLEL) return res.status(503).json({ error: 'Serveur occupé, réessaie dans une minute.' })
        hits.set(number, [...recent, Date.now()])
        active++

        const video = req.body?.type === 'video'
        let dir
        const clean = () => { if (dir) fs.rmSync(dir, { recursive: true, force: true }) }
        try {
            await ensureBin()
            dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-'))
            const args = ['--no-playlist', '--js-runtimes', 'node', '--max-filesize', '50M',
                '-f', video ? 'best[ext=mp4][height<=480]/18/best[ext=mp4]' : 'bestaudio[ext=m4a]/bestaudio',
                '-o', path.join(dir, 'media.%(ext)s'), '--print', 'after_move:title', '--no-simulate']
            let cookies = []
            if (fs.existsSync(SECRET)) {
                // copie par demande : le secret est en lecture seule et yt-dlp réécrit le fichier
                const copy = path.join(dir, 'c.txt')
                fs.copyFileSync(SECRET, copy)
                cookies = ['--cookies', copy]
            }
            // YouTube refuse parfois un mode : avec cookies, puis sans, puis d'autres lecteurs
            const tries = [cookies, [], ['--extractor-args', 'youtube:player_client=android_vr,tv']]
            let stdout
            for (const [i, extra] of tries.entries()) {
                try {
                    ;({ stdout } = await run(BIN, [...args, ...extra, '--', url], { timeout: 55000 }))
                    break
                } catch (e) {
                    console.error(`download essai ${i + 1} :`, String(e.stderr || e.message).slice(-300))
                    if (i === tries.length - 1) throw e
                }
            }
            const file = fs.readdirSync(dir).find((f) => f.startsWith('media.') && !f.endsWith('.part'))
            if (!file) throw new Error('aucun fichier (trop lourd ou introuvable)')
            res.set('X-Title', encodeURIComponent(stdout.trim().slice(0, 100)))
            res.download(path.join(dir, file), file, clean)
        } catch (e) {
            console.error('download :', String(e.stderr || e.message).slice(-300))
            clean()
            res.status(502).json({ error: 'Téléchargement impossible (vidéo trop lourde, bloquée ou introuvable).' })
        } finally {
            active--
        }
    })
}
