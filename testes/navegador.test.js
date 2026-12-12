// Teste no navegador de verdade (Chromium + Playwright), com o backend simulado.
// Se o Playwright não estiver instalado (ex.: no GitHub Actions), é pulado.
// Rodar no PC: npm i -D playwright && npx playwright install chromium && node --test testes/
const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");

let playwright = null;
try { playwright = require("playwright"); } catch (e) { }

const PASTA = path.join(__dirname, "..");
const BACKEND = fs.readFileSync(path.join(PASTA, "config.js"), "utf8").match(/BACKEND_URL\s*=\s*"([^"]+)"/)[1];
const MEMBROS = [
    { tag: "#P1", nome: "Tigrão", cv: 18, status: "titular", totalEstrelas: 12, totalDestruicao: 560, guerras: 2 },
    { tag: "#P2", nome: "Lua Cheia", cv: 17, status: "titular", totalEstrelas: 9, totalDestruicao: 480, guerras: 2 }
];

function servirPasta() {
    return new Promise(ok => {
        const srv = http.createServer((req, res) => {
            const arq = path.join(PASTA, decodeURIComponent(req.url.split("?")[0]).replace(/^\/+/, "") || "index.html");
            if (!arq.startsWith(PASTA) || !fs.existsSync(arq) || fs.statSync(arq).isDirectory()) { res.writeHead(404); return res.end(); }
            const tipos = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
            res.writeHead(200, { "Content-Type": (tipos[path.extname(arq)] || "application/octet-stream") + "; charset=utf-8" });
            fs.createReadStream(arq).pipe(res);
        }).listen(0, "127.0.0.1", () => ok(srv));
    });
}

test("ranking: servidor fora mostra a última cópia e a faixa de aviso", { skip: !playwright && "Playwright não instalado" }, async () => {
    const srv = await servirPasta();
    const site = `http://127.0.0.1:${srv.address().port}`;
    const navegador = await playwright.chromium.launch();
    try {
        const pagina = await navegador.newPage();
        let servidorNoAr = true;
        await pagina.route(`${BACKEND}/**`, rota => {
            if (!servidorNoAr) return rota.abort("connectionrefused");
            const url = rota.request().url();
            const corpo = url.endsWith("/membros") ? MEMBROS : {};
            return rota.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify(corpo) });
        });
        await pagina.route(/^https:\/\/(?!127\.0\.0\.1).*/, rota => rota.request().url().startsWith(BACKEND) ? rota.fallback() : rota.abort());

        // 1) Servidor no ar: carrega e guarda
        await pagina.goto(`${site}/index.html`);
        await pagina.waitForFunction(() => document.body.innerText.includes("Tigrão"));
        assert.equal(await pagina.locator("#aviso-conexao").count(), 0);
        await pagina.waitForFunction(() => !!localStorage.getItem("conexao:v1:/membros"));

        // 2) Servidor cai: a página continua com os dados e mostra a faixa
        servidorNoAr = false;
        await pagina.reload();
        await pagina.waitForSelector("#aviso-conexao");
        const aviso = await pagina.locator("#aviso-conexao").innerText();
        assert.match(aviso, /Servidor fora do ar/);
        assert.match(aviso, /agora mesmo|há \d+ min/);
        await pagina.waitForFunction(() => document.body.innerText.includes("Tigrão"));

        // 3) Sem cópia (outra pessoa, aparelho novo): só o aviso
        await pagina.evaluate(() => localStorage.clear());
        await pagina.reload();
        await pagina.waitForSelector("#aviso-conexao");
        assert.match(await pagina.locator("#aviso-conexao").innerText(), /Alguns dados não puderam ser carregados/);
    } finally {
        await navegador.close();
        srv.close();
    }
});
