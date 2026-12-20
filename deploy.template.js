// Script de déploiement généré par mini-akane pour ton numéro (à enregistrer sous le nom index.js).
// Il clone le bot, restaure TA session WhatsApp, installe les dépendances et démarre.
// ⚠️ Ce fichier contient ta session : ne le partage jamais.
const fs = require("fs");
const path = require("path");
const { spawn, execSync } = require("child_process");

const CFG = /*CFG*/{}/*END*/;

const BOT_DIR = path.join(__dirname, "bot");
const FR = CFG.lang !== "en";

const c = {
    reset:  "\x1b[0m",
    pink:   "\x1b[35m",
    green:  "\x1b[32m",
    red:    "\x1b[31m",
    cyan:   "\x1b[36m",
    yellow: "\x1b[33m",
    bold:   "\x1b[1m",
};

const ok  = (m) => console.log(`${c.green}  ✔  ${m}${c.reset}`);
const err = (m) => console.log(`${c.red}  ✘  ${m}${c.reset}`);
const inf = (m) => console.log(`${c.cyan}  ◈  ${m}${c.reset}`);

function banner() {
    console.log(`${c.pink}${c.bold}`);
    console.log(`  ┌────────────────────────────────────┐`);
    console.log(`  │       🌸  AKANE MD ${FR ? "DÉPLOIEMENT" : "DEPLOYMENT "}  🌸   │`);
    console.log(`  └────────────────────────────────────┘`);
    console.log(`${c.reset}`);
}

async function progress(label, fn) {
    const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
    let i = 0;
    process.stdout.write(`\r${c.yellow}  ${frames[0]}  ${label}...${c.reset}`);
    const timer = setInterval(() => {
        process.stdout.write(`\r${c.yellow}  ${frames[i++ % frames.length]}  ${label}...${c.reset}`);
    }, 80);
    try {
        const result = await fn();
        clearInterval(timer);
        process.stdout.write(`\r${c.green}  ✔  ${label}${c.reset}\n`);
        return result;
    } catch (e) {
        clearInterval(timer);
        process.stdout.write(`\r${c.red}  ✘  ${label}${c.reset}\n`);
        throw e;
    }
}

// Supprime l'ancienne installation (le dossier "bot") avant un nouveau clonage
function clean() {
    fs.rmSync(BOT_DIR, { recursive: true, force: true });
}

function setup() {
    ["sessions", "data", "temp", "database"].forEach((d) => {
        fs.mkdirSync(path.join(BOT_DIR, d), { recursive: true });
    });

    // Ta session WhatsApp : écrite une seule fois (le bot la met ensuite à jour lui-même)
    const creds = path.join(BOT_DIR, "sessions", "creds.json");
    if (!fs.existsSync(creds)) {
        const b64 = String(CFG.sessionId).replace(/^AKANE~/, "");
        fs.writeFileSync(creds, Buffer.from(b64, "base64"));
    }

    const cfg = path.join(BOT_DIR, "data", "config.json");
    if (!fs.existsSync(cfg)) {
        fs.writeFileSync(cfg, JSON.stringify({
            prefix: CFG.prefix,
            botName: "AKANE MD",
            owner: CFG.number,
            reaction: "🌸",
            channelLink: "https://whatsapp.com/channel/0029VbBzhyQ4NVisPH1NSe1R"
        }, null, 2));
    }

    const ax = path.join(BOT_DIR, "AKANEX", "akanex.js");
    if (fs.existsSync(ax)) {
        fs.writeFileSync(ax,
            fs.readFileSync(ax, "utf8")
              .replace(/phoneNumber:\s*['"]\d+['"]/, `phoneNumber: '${CFG.number}'`)
        );
    }

    // Réglages choisis sur le site, lus par le bot
    process.env.SESSION_ID   = CFG.sessionId;
    process.env.OWNER_NUMBER = CFG.number;
    process.env.BOT_PREFIX   = CFG.prefix;
    process.env.BOT_LANG     = CFG.lang;
    process.env.BOT_THEME    = CFG.theme || "";
    process.env.BOT_THEME_IMAGE = CFG.themeImage || "";
    process.env.BOT_PUBLIC   = CFG.access === "public" ? "1" : "";
}

function installDeps() {
    return new Promise((resolve, reject) => {
        let out = "";
        const p = spawn("npm", ["install", "--no-audit", "--no-fund"], { stdio: "pipe", shell: true, cwd: BOT_DIR });
        p.stdout.on("data", (d) => { out += d; });
        p.stderr.on("data", (d) => { out += d; });
        p.on("close", (code) => code === 0
            ? resolve()
            : reject(new Error("npm install failed\n" + out.slice(-600))));
    });
}

async function startBot() {
    inf(FR ? "Démarrage d'AKANE MD..." : "Starting AKANE MD...");
    try {
        process.chdir(BOT_DIR);   // le bot lit ses dossiers (sessions, data...) depuis son dossier
        const { pathToFileURL } = require("url");
        const { default: connect } = await import(pathToFileURL(path.join(BOT_DIR, "AKANEX", "akanex.js")).href);
        const { default: handler } = await import(pathToFileURL(path.join(BOT_DIR, "akane", "akanes.js")).href);
        await connect(handler);
    } catch (e) {
        err(`Erreur: ${e.message}`);
        setTimeout(startBot, 5000);
    }
}

async function main() {
    banner();
    inf(`${FR ? "Numéro" : "Number"} : ${CFG.number}\n`);
    try {
        const installed =
            fs.existsSync(path.join(BOT_DIR, "AKANEX", "akanex.js")) &&
            fs.existsSync(path.join(BOT_DIR, "node_modules"));

        if (!installed) {
            await progress(FR ? "Nettoyage" : "Cleaning", async () => clean());
            await progress(FR ? "Clonage GitHub" : "Cloning GitHub", async () =>
                execSync(`git clone ${CFG.repo} "${BOT_DIR}"`, { stdio: "pipe" }));
        } else {
            inf(FR ? "Bot déjà installé, démarrage rapide." : "Bot already installed, fast start.");
        }

        await progress("Configuration", async () => setup());

        if (!installed) {
            await progress(FR ? "Installation des dépendances" : "Installing dependencies", () => installDeps());
        }

        console.log(`\n${c.pink}${c.bold}  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${c.reset}`);
        ok(FR ? "Déploiement terminé — lancement du bot...\n" : "Deployment done — starting the bot...\n");
        await startBot();
    } catch (e) {
        err(`${FR ? "Déploiement échoué" : "Deployment failed"} : ${e.message}`);
        process.exit(1);
    }
}

main();
