// index.js — mini-akane : site de jumelage WhatsApp.
// Le visiteur associe son numéro (code de jumelage ou QR), le site génère sa session,
// lui envoie sur WhatsApp un deploy.js prêt à l'emploi + le code de session, puis oublie tout.
// Rien n'est hébergé ici : chacun déploie son bot sur son propre serveur.
import express from 'express'
import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'
import { fileURLToPath } from 'url'
import pino from 'pino'
import QRCode from 'qrcode'
import { downloadRoute } from './download.js'

// Fork Baileys v7 : https://github.com/itsliaaa/baileys (ESM). Import en namespace pour
// tolérer les exports absents du README (Browsers, jidNormalizedUser...).
import * as B from '@itsliaaa/baileys'
const makeWASocket = B.makeWASocket || B.default
const { useMultiFileAuthState, DisconnectReason, Browsers, jidNormalizedUser } = B

// Version WhatsApp Web à jour (une version périmée donne l'erreur 405 Connection Failure)
let waVersion = null, waVersionAt = 0
async function getVersion() {
    if (waVersion && Date.now() - waVersionAt < 3600000) return waVersion
    try {
        const r = await B.fetchLatestBaileysVersion?.()
        if (r?.version) { waVersion = r.version; waVersionAt = Date.now(); console.log('version WhatsApp Web :', waVersion.join('.')) }
    } catch (e) { console.error('⚠️ version WhatsApp introuvable :', e?.message) }
    return waVersion
}

// ── À ADAPTER ────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000
const REPOS = {                       // dépôt cloné par le deploy.js selon la langue choisie
    fr: process.env.REPO_FR || 'https://github.com/akanefx2003/MINI-AKANE-VF.git',
    en: process.env.REPO_EN || 'https://github.com/akanefx2003/MINI-AKANE-VE.git'
}
const MENU_IMAGES = {                // photo du menu du bot selon la langue (envoyée au bot via BOT_THEME_IMAGE)
    fr: process.env.MENU_IMAGE_FR || 'https://tinyurl.com/29jq99jw',
    en: process.env.MENU_IMAGE_EN || 'https://tinyurl.com/2a2sq6e5'
}
const LINKS = {
    channel: 'https://whatsapp.com/channel/0029VbE3PI53WHTgnzuQ4Z2l',
    youtube: 'https://youtube.com/@akanefx-j3k9o',
    github:  'https://github.com/akanefx2003',
    tuto:    process.env.TUTO_URL || ''
}
const PAIR_CODE = (process.env.PAIR_CODE || 'AKANEMD9').toUpperCase()   // code de jumelage fixe (8 car., sans 0/I/O/U)
const GC_LINK = 'https://chat.whatsapp.com/F9yJB6Xnbks55gS6URvdX2'
const KATABUMP_LINK = 'https://rl.katabump.fr/2def14'
const PHOTO_URL = 'https://tinyurl.com/22lz62bv'                          // photo du message de confirmation
const TUTO_BUTTON_URL = process.env.TUTO_URL || 'https://youtube.com/@akanefx-j3k9o'   // bouton "Voir le tuto"
const MAX_PENDING = Number(process.env.MAX_PENDING || 8)   // jumelages simultanés (RAM)
const PAIR_TTL_MS = 6 * 60 * 1000                            // le code expire après 6 min
const SITE_URL = (process.env.SITE_URL || '').replace(/\/+$/, '')   // URL publique du site (ex. https://mon-site.com), recommandé
const SESSION_TTL_MS = 60 * 60 * 1000                        // un code de session court vit 1 h
// ─────────────────────────────────────────────────────────────────────────────

const here = (f) => new URL(f, import.meta.url)
const TEMPLATE = fs.readFileSync(here('./deploy.template.js'), 'utf8')
const CFG_MARK = '/*CFG*/{}/*END*/'
const buildDeploy = (cfg) => TEMPLATE.replace(CFG_MARK, () => JSON.stringify(cfg, null, 2))

// ── Coffre de sessions : code court de 6 lettres -> session (mémoire, usage unique) ──
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const vault = new Map() // code -> { session, exp }
function storeSession(session) {
    let code
    do { code = Array.from({ length: 6 }, () => ALPHA[crypto.randomInt(ALPHA.length)]).join('') } while (vault.has(code))
    vault.set(code, { session, exp: Date.now() + SESSION_TTL_MS })
    return code
}
setInterval(() => { const now = Date.now(); for (const [c, v] of vault) if (v.exp < now) vault.delete(c) }, 60000).unref()
const sessHits = new Map()
function limitedSess(ip) {
    const now = Date.now()
    const list = (sessHits.get(ip) || []).filter((t) => now - t < 600000)
    list.push(now); sessHits.set(ip, list)
    return list.length > 15
}
setInterval(() => { const now = Date.now(); for (const [ip, l] of sessHits) if (!l.some((t) => now - t < 600000)) sessHits.delete(ip) }, 600000).unref()

// ── Bots actifs : le deploy.js de l'utilisateur envoie un signal tant que son bot est connecté ──
// Clé par défaut : elle reste la même après un redéploiement (ne sert qu'au compteur de bots en ligne)
const BOT_SECRET = process.env.BOT_SECRET || '6181332e5f93c737cac321286587b35ffdc391ef00e98a41ab8f1f6768d17316'
const botKey = (number) => crypto.createHmac('sha256', BOT_SECRET).update(String(number)).digest('hex').slice(0, 32)
const BOT_UP_MS = 150000                                   // sans signal depuis 2 min 30 : considéré déconnecté
const BOTS_FILE = fileURLToPath(here('./bots.json'))
const bots = new Map()                                     // numéro -> { last, up }
try { for (const [n, b] of Object.entries(JSON.parse(fs.readFileSync(BOTS_FILE, 'utf-8')))) bots.set(n, b) } catch {}
let botsSaveT = null
const saveBots = () => { clearTimeout(botsSaveT); botsSaveT = setTimeout(() => { try { fs.writeFileSync(BOTS_FILE, JSON.stringify(Object.fromEntries(bots))) } catch {} }, 2000) }
const isUp = (b) => !!b && b.up && Date.now() - b.last < BOT_UP_MS
const botsUp = () => [...bots.values()].filter(isUp).length
setInterval(() => { const now = Date.now(); for (const [n, b] of bots) if (now - b.last > 7 * 86400000) bots.delete(n) }, 3600000).unref()

const log = (entry, msg) => console.log(`[…${entry.number.slice(-3)}] ${msg}`)
const digits = (v) => String(v || '').replace(/\D/g, '')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function loadThemes() {
    try {
        return Object.entries(JSON.parse(fs.readFileSync(here('./themes.json'), 'utf-8')))
            .filter(([, url]) => typeof url === 'string' && /^https?:\/\//.test(url.trim()))
            .map(([name, url]) => ({ key: name, label: name, image: url.trim() }))
    } catch (e) {
        console.error('❌ themes.json illisible :', e.message)
        return []
    }
}

// Compteur de sessions générées (juste un nombre, aucun numéro conservé)
const STATS_FILE = fileURLToPath(here('./stats.json'))
let totalUsers = 0
try { totalUsers = JSON.parse(fs.readFileSync(STATS_FILE, 'utf-8')).total || 0 } catch {}
const saveStats = () => { try { fs.writeFileSync(STATS_FILE, JSON.stringify({ total: totalUsers })) } catch {} }

// Anti-spam simple par IP : 6 demandes / 10 min
const hits = new Map()
function limited(ip) {
    const now = Date.now()
    const list = (hits.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000)
    list.push(now); hits.set(ip, list)
    return list.length > 6
}
setInterval(() => { const now = Date.now(); for (const [ip, l] of hits) if (!l.some((t) => now - t < 600000)) hits.delete(ip) }, 600000).unref()

// ── Jumelages en cours ───────────────────────────────────────────────────────
const pending = new Map() // number -> entry
const activeCount = () => [...pending.values()].filter((e) => !e.closed).length

function shutdown(entry) {
    entry.closed = true
    clearTimeout(entry.timer)
    clearTimeout(entry.watchdog)
    try { entry.sock?.ev.removeAllListeners('connection.update') } catch {}
    try { entry.sock?.end(undefined) } catch {}   // on ferme la socket SANS logout : la session reste valable
    setTimeout(() => fs.rm(entry.dir, { recursive: true, force: true }, () => {}), 5000).unref()
    setTimeout(() => { if (pending.get(entry.number) === entry) pending.delete(entry.number) }, 5 * 60 * 1000).unref()
}

function fail(entry, message) {
    if (entry.status === 'exported') return
    entry.status = 'error'
    entry.error = message
    shutdown(entry)
}

async function connect(entry) {
    if (entry.closed) return
    const { state, saveCreds } = await useMultiFileAuthState(entry.dir)
    if (entry.closed) return

    const version = await getVersion()
    if (entry.closed) return
    const config = {
        auth: state,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        keepAliveIntervalMs: 10000
    }
    if (version) config.version = version
    if (Browsers?.ubuntu) config.browser = Browsers.ubuntu('Chrome')

    const sock = makeWASocket(config)
    entry.sock = sock
    let asked = false
    // Demande du code de jumelage (sur l'événement "qr", ou via le minuteur de secours)
    async function requestCode(viaTimer) {
        if (entry.method === 'qr' || asked || entry.closed || entry.sock !== sock || sock.authState.creds.registered) return
        asked = true
        try {
            try {
                await sock.requestPairingCode(entry.number, PAIR_CODE)
                entry.code = PAIR_CODE
            } catch (e1) {
                log(entry, 'code fixe refusé, code aléatoire : ' + (e1?.message || e1))
                entry.code = await sock.requestPairingCode(entry.number)
            }
            if (entry.closed || entry.sock !== sock) return
            entry.status = 'ready'
            log(entry, 'code de jumelage prêt')
        } catch (e) {
            if (viaTimer) { asked = false; return }   // socket pas prête : l'événement "qr" réessaiera
            console.error('❌ requestPairingCode :', e?.message)
            fail(entry, 'WhatsApp a refusé la demande de code. Vérifie le numéro (format international) puis réessaie.')
        }
    }
    setTimeout(() => requestCode(true), 6000)
    sock.ev.on('creds.update', (u) => { saveCreds(); if (u?.registered) log(entry, 'jumelage accepté par WhatsApp') })

    sock.ev.on('connection.update', async (u) => {
        if (entry.closed || entry.sock !== sock) return
        const { connection, lastDisconnect, qr } = u
        if (connection) log(entry, `connexion : ${connection}${lastDisconnect ? ' (' + (lastDisconnect.error?.output?.statusCode ?? '?') + ' ' + (lastDisconnect.error?.message || '') + ')' : ''}`)

        // WhatsApp émet le "qr" quand la socket est prête à jumeler : c'est LE bon moment pour demander le code
        if (qr) {
            if (entry.method === 'qr') {
                try { entry.qr = await QRCode.toDataURL(qr, { margin: 1, width: 320 }); entry.status = 'ready' } catch {}
            } else {
                await sleep(1500)
                await requestCode()
            }
        }

        if (connection === 'open') return deliver(entry, sock)

        if (connection === 'close') {
            const code = lastDisconnect?.error?.output?.statusCode
            if (code === DisconnectReason.loggedOut) return fail(entry, 'WhatsApp a refusé la connexion. Recommence.')
            if (entry.delivering) return
            if (++entry.retries > 6) return fail(entry, 'Connexion à WhatsApp impossible. Réessaie dans un instant.')
            if (state.creds.registered) entry.status = 'exporting'   // jumelage réussi, WhatsApp relance la socket
            setTimeout(() => connect(entry).catch((e) => fail(entry, e.message)), 1500)
        }
    })
}

function confirmCaption(entry) {
    const fr = entry.lang !== 'en'
    const theme = entry.theme || 'Jin Woo'
    const head = `*╭⊷─────────◈*
*┣ ⌬ mini-akane v1.0.0*
*┣ ⌬ ${fr ? 'préfixe' : 'prefix'} : ${entry.prefix}*
*┣ ⌬ theme: ${theme}*
*┣ ⌬ session : ${entry.shortCode}*
*┣ ⌬ gc-link :* ${GC_LINK}
`
    const steps = fr
        ? `*┣➊ Créé un compte katabump :* ${KATABUMP_LINK}
*┣➋ Créé ton serveur*
*┣➌ Après va sur ton serveur et créé un fichier que tu nommeras \`index.js\`, puis colles-y ta session (bouton ci-dessous)*
*┣➍ Après enregistre et démarre le serveur puis patientez quelques minutes*
*┣➎ En fin quand vous verrez bot connecter avec succès ça veut dire que le bot est déployer*
`
        : `*┣➊ Create a katabump account:* ${KATABUMP_LINK}
*┣➋ Create your server*
*┣➌ Then go to your server and create a file named \`index.js\`, and paste your session in it (button below)*
*┣➍ Save, start the server and wait a few minutes*
*┣➎ When you see "bot connected successfully", your bot is deployed*
`
    return head + steps + `*╰⊷─────────◈*\n> *_𝙼𝚒𝚗𝚒-𝚊𝚔𝚊𝚗𝚎 Ⓐ_*`
}

async function deliver(entry, sock) {
    if (entry.delivering) return
    entry.delivering = true
    entry.status = 'exporting'
    try {
        await sleep(3000) // laisse saveCreds écrire creds.json
        // Attendre les clés de synchronisation envoyées par le téléphone (nécessaires à .clean)
        const hasSyncKey = () => fs.readdirSync(entry.dir).some((f) => f.startsWith('app-state-sync-key-'))
        for (let i = 0; i < 40 && !hasSyncKey(); i++) await sleep(1000)
        if (!hasSyncKey()) log(entry, 'clés de synchronisation non reçues')
        await sleep(2000)
        // Tout le dossier de session, pas seulement creds.json
        const files = {}
        for (const f of fs.readdirSync(entry.dir)) if (f.endsWith('.json')) files[f] = fs.readFileSync(path.join(entry.dir, f), 'utf8')
        const sessionId = 'AKANE~' + Buffer.from(JSON.stringify({ files })).toString('base64')
        entry.shortCode = storeSession(sessionId)
        const script = buildDeploy({
            number: entry.number, prefix: entry.prefix, lang: entry.lang,
            theme: entry.theme, themeImage: MENU_IMAGES[entry.lang] || entry.themeImage, access: entry.access,
            repo: REPOS[entry.lang], sessionId: entry.shortCode, site: entry.site, key: botKey(entry.number)
        })
        const jid = jidNormalizedUser(sock.user.id)
        const fr = entry.lang !== 'en'
        const caption = confirmCaption(entry)
        const buttons = [
            { text: fr ? '📋 Copier ma session' : '📋 Copy my session', copy: script },
            { text: fr ? '🎬 Voir le tuto' : '🎬 Watch the tutorial', url: TUTO_BUTTON_URL }
        ]
        try {
            await sock.sendMessage(jid, { image: { url: PHOTO_URL }, caption, nativeFlow: buttons })
        } catch (e1) {
            log(entry, 'envoi image+boutons échoué : ' + (e1?.message || e1))
            try { await sock.sendMessage(jid, { text: caption, nativeFlow: buttons }) }
            catch (e2) {
                // Dernier recours seulement : sans boutons, le script part en texte pour ne pas être perdu
                log(entry, 'envoi boutons échoué : ' + (e2?.message || e2))
                await sock.sendMessage(jid, { text: caption })
                await sock.sendMessage(jid, { text: script })
            }
        }
        await sleep(2500)
        entry.status = 'exported'
        log(entry, 'message de confirmation envoyé')
        totalUsers++; saveStats()
        shutdown(entry)
    } catch (e) {
        console.error('❌ envoi échoué :', e.message)   // jamais la session dans les logs
        fail(entry, 'Jumelage réussi, mais l’envoi sur WhatsApp a échoué. Recommence.')
    }
}

// ── API (mêmes routes que la page public/index.html) ─────────────────────────
const app = express()
app.use(express.json({ limit: '20kb' }))
app.set('trust proxy', true)
downloadRoute(app, botKey, digits)

app.get('/api/themes', (req, res) => res.json({ themes: loadThemes() }))

app.get('/api/stats', (req, res) => {
    res.set('Cache-Control', 'no-store')
    res.json({ connected: botsUp(), disconnected: bots.size - botsUp(), totalUsers, ...LINKS })
})

app.post('/api/account', (req, res) => res.json({ list: [] }))

app.post('/api/pair', async (req, res) => {
    const b = req.body || {}
    const number = digits(b.number)
    const prefix = b.prefix
    const lang = b.lang === 'en' ? 'en' : 'fr'
    const access = b.access === 'public' ? 'public' : 'private'
    const method = b.method === 'qr' ? 'qr' : 'code'

    if (number.length < 8 || number.length > 15) return res.json({ error: 'Numéro invalide (format international, sans + ni espaces)' })
    if (typeof prefix !== 'string' || !prefix || prefix.length > 3 || /\s/.test(prefix)) return res.json({ error: 'Le préfixe doit faire 1 à 3 caractères, sans espace.' })
    if (limited(req.ip)) return res.json({ error: 'Trop de demandes, réessaie dans quelques minutes.' })

    const old = pending.get(number)
    if (old && !old.closed) shutdown(old)
    if (activeCount() >= MAX_PENDING) return res.json({ error: 'Le serveur est occupé, réessaie dans une minute.' })

    const th = loadThemes().find((t) => t.key === b.theme)
    const dir = path.join(os.tmpdir(), 'akane-pair', `${number}-${Date.now()}`)
    fs.mkdirSync(dir, { recursive: true })

    const entry = {
        number, prefix, lang, access, method, dir,
        theme: th?.key || '', themeImage: th?.image || '',
        status: 'pending', code: null, qr: null, error: null,
        retries: 0, closed: false, delivering: false, sock: null, timer: null, watchdog: null,
        site: SITE_URL || `${req.protocol}://${req.get('host')}`
    }
    entry.timer = setTimeout(() => fail(entry, 'Le code a expiré. Recommence.'), PAIR_TTL_MS)
    pending.set(number, entry)
    connect(entry).catch((e) => { console.error('❌ connexion :', e.message); fail(entry, 'Impossible de joindre WhatsApp. Réessaie.') })

    entry.watchdog = setTimeout(() => { if (!entry.code && !entry.qr && entry.status === 'pending') fail(entry, 'WhatsApp ne répond pas. Réessaie dans un instant.') }, 30000)

    res.json({ ok: true, number, secret: crypto.randomBytes(12).toString('hex') })
})

app.get('/api/code/:number', (req, res) => {
    res.set('Cache-Control', 'no-store')
    const e = pending.get(digits(req.params.number))
    if (!e) return res.json({ status: 'not_found' })
    res.json({ status: e.status, code: e.code, qr: e.qr, method: e.method, error: e.error })
})

// Signal envoyé par le deploy.js tant que le bot est connecté (clé = HMAC du numéro)
app.post('/api/bot/ping', (req, res) => {
    const number = digits(req.body?.number)
    const key = String(req.body?.key || '')
    const good = botKey(number)
    if (number.length < 8 || key.length !== good.length || !crypto.timingSafeEqual(Buffer.from(key), Buffer.from(good))) return res.status(403).json({ error: 'refusé' })
    const up = req.body?.up !== false
    const prev = bots.get(number)
    bots.set(number, { last: Date.now(), up })
    if (!prev || prev.up !== up) { console.log(`[…${number.slice(-3)}] bot ${up ? 'actif' : 'arrêté'} (${botsUp()} en ligne)`); saveBots() }
    res.json({ ok: true })
})
app.get('/api/bot/status/:number', (req, res) => {
    res.set('Cache-Control', 'no-store')
    res.json({ up: isUp(bots.get(digits(req.params.number))) })
})

// Le deploy.js récupère ici la session à partir du code court (usage unique)
app.get('/api/session/:code', (req, res) => {
    res.set('Cache-Control', 'no-store')
    if (limitedSess(req.ip)) return res.status(429).json({ error: 'Trop de tentatives, réessaie plus tard.' })
    const code = String(req.params.code || '').toUpperCase()
    const v = vault.get(code)
    if (!v || v.exp < Date.now()) return res.status(404).json({ error: 'Code invalide ou expiré.' })
    vault.delete(code)
    res.json({ session: v.session })
})

// Plus de bot hébergé ici : ces routes restent pour que la page ne plante pas
app.post('/api/restart', (req, res) => res.json({ error: 'Ton bot tourne sur ton propre serveur : redémarre-le depuis ton panel.' }))
app.post('/api/disconnect', (req, res) => {
    const e = pending.get(digits(req.body?.number))
    if (e && !e.closed) { e.status = 'error'; e.error = 'Annulé.'; shutdown(e) }
    res.json({ ok: true })
})

app.post('/api/theme-suggestions', (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 60)
    const source = String(req.body?.source || '').trim().slice(0, 60)
    if (name.length < 2 || source.length < 2) return res.json({ error: 'Indique le nom du perso et le film ou l’anime.' })
    try { fs.appendFileSync(fileURLToPath(here('./suggestions.txt')), `${new Date().toISOString()} | ${name} | ${source}\n`) } catch {}
    res.json({ ok: true })
})

app.use(express.static(fileURLToPath(here('./public'))))

app.get('/ping', (req, res) => res.send('pong'))
app.get('/health', (req, res) => res.json({ status: 'ok', uptime: process.uptime(), pending: activeCount(), total: totalUsers }))

process.on('unhandledRejection', (err) => console.error('⚠️ unhandledRejection :', err?.message || err))
process.on('uncaughtException', (err) => console.error('⚠️ uncaughtException :', err?.message || err))

app.listen(PORT, () => console.log('mini-akane -> http://localhost:' + PORT))
