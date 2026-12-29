// Script de déploiement mini-akane (à enregistrer sous le nom index.js).
// Il clone le bot, récupère ta session avec ton code court, installe tout et démarre.
// Le code de session est à usage unique et expire au bout d'une heure : ne le partage pas.
const fs = require("fs"), path = require("path"), { execSync, spawn } = require("child_process");
const CFG = /*CFG*/{}/*END*/;
const BAILEYS = "0.3.19"; // version figée de @itsliaaa/baileys
const DIR = path.join(__dirname, "bot"), run = (c) => execSync(c, { stdio: "inherit", cwd: DIR });
const write = (f, d) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, d); };

(async () => {
  if (!fs.existsSync(path.join(DIR, "node_modules"))) {
    fs.rmSync(DIR, { recursive: true, force: true });
    execSync(`git clone ${CFG.repo} "${DIR}"`, { stdio: "inherit" });
    run("npm install --no-audit --no-fund");
    run(`npm install @itsliaaa/baileys@${BAILEYS} --save-exact --no-audit --no-fund`);
  }
  const creds = path.join(DIR, "sessions", "main", "creds.json");
  if (!fs.existsSync(creds)) {
    let j = {};
    try { j = await (await fetch(`${CFG.site}/api/session/${CFG.sessionId}`)).json(); } catch (e) { j = { error: e.message }; }
    if (!j.session) { console.error("Session refusee :", j.error || "reponse vide"); process.exit(1); }
    const data = JSON.parse(Buffer.from(String(j.session).replace(/^AKANE~/, ""), "base64").toString("utf8"));
    for (const [name, content] of Object.entries(data.files || {})) write(path.join(path.dirname(creds), path.basename(name)), content);
    if (!fs.existsSync(creds)) { console.error("Session incomplete"); process.exit(1); }
  }
  const conf = path.join(DIR, "database", "config.json");
  if (!fs.existsSync(conf)) write(conf, JSON.stringify({ owner: CFG.number, prefix: CFG.prefix, publicMode: CFG.access === "public", sudoList: [], reaction: "🍀", lang: CFG.lang, theme: CFG.theme || undefined }, null, 2));
  Object.assign(process.env, { OWNER_NUMBER: CFG.number, BOT_PREFIX: CFG.prefix, BOT_LANG: CFG.lang, BOT_THEME_IMAGE: CFG.themeImage || "", MINI_SITE: CFG.site, MINI_KEY: CFG.key });
  const ping = (up) => fetch(`${CFG.site}/api/bot/ping`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ number: CFG.number, key: CFG.key, up }) }).catch(() => {});
  const launch = () => new Promise((done) => {
    const p = spawn("node", ["index.js"], { cwd: DIR, stdio: ["inherit", "pipe", "inherit"] });
    let up = false;
    const beat = setInterval(() => up && ping(true), 45000);
    p.stdout.on("data", (d) => {
      process.stdout.write(d);
      const t = String(d);
      if (/\[main\] (connecté|connected)/.test(t)) { up = true; ping(true); }
      if (/Connexion fermée|Connection closed/.test(t)) { up = false; ping(false); }
    });
    p.on("exit", () => { clearInterval(beat); ping(false); done(); });
  });
  for (;;) { await launch(); await new Promise((r) => setTimeout(r, 3000)); }
})();
