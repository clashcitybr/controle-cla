// Testes das regras do conexao.js (rodar: node --test testes/)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const C = require("../conexao.js");

const BACKEND = "https://cork-dice-gala.ngrok-free.dev";

function armazenamentoFalso(limiteItens = Infinity) {
    const m = new Map();
    return {
        get length() { return m.size; },
        key: i => [...m.keys()][i] ?? null,
        getItem: k => (m.has(k) ? m.get(k) : null),
        setItem(k, v) { if (!m.has(k) && m.size >= limiteItens) throw new Error("QuotaExceededError"); m.set(k, String(v)); },
        removeItem: k => m.delete(k),
        _mapa: m
    };
}

test("textoHaQuanto", () => {
    assert.equal(C.textoHaQuanto(10 * 1000), "agora mesmo");
    assert.equal(C.textoHaQuanto(60 * 1000), "há 1 min");
    assert.equal(C.textoHaQuanto(12 * 60 * 1000 + 59 * 1000), "há 12 min");
    assert.equal(C.textoHaQuanto(3 * 60 * 60 * 1000), "há 3 h");
    assert.equal(C.textoHaQuanto(26 * 60 * 60 * 1000), "há 1 dia");
    assert.equal(C.textoHaQuanto(80 * 60 * 60 * 1000), "há 3 dias");
    assert.equal(C.textoHaQuanto(-5), "agora mesmo");
});

test("ehDoBackend só pega chamadas para o BACKEND_URL", () => {
    assert.equal(C.ehDoBackend(`${BACKEND}/membros`, BACKEND), true);
    assert.equal(C.ehDoBackend(`${BACKEND}/jogador/%23ABC/guerras`, BACKEND + "/"), true);
    assert.equal(C.ehDoBackend("https://cdnjs.cloudflare.com/x.js", BACKEND), false);
    assert.equal(C.ehDoBackend(`${BACKEND}.outro.com/membros`, BACKEND), false);
    assert.equal(C.ehDoBackend(`${BACKEND}/membros`, undefined), false);
});

test("chaveCache usa só o caminho (vale mesmo se o endereço do ngrok mudar)", () => {
    assert.equal(C.chaveCache(`${BACKEND}/membros`, BACKEND), C.PREFIXO_CACHE + "/membros");
    assert.equal(C.chaveCache("https://novo.ngrok-free.dev/membros", "https://novo.ngrok-free.dev"), C.PREFIXO_CACHE + "/membros");
});

test("servidorFora: erro de rede e 502/503/504 sim; 404/500 e cancelamento não", () => {
    assert.equal(C.servidorFora(null, new TypeError("Failed to fetch")), true);
    assert.equal(C.servidorFora(null, Object.assign(new Error("x"), { name: "AbortError" })), false);
    for (const s of [502, 503, 504]) assert.equal(C.servidorFora({ status: s }), true);
    for (const s of [200, 401, 404, 500]) assert.equal(C.servidorFora({ status: s }), false);
});

test("textoAviso: servidor fora x sem internet, com e sem cópia", () => {
    const agora = 1_000_000_000;
    assert.equal(C.textoAviso({ online: true, quandoCopia: agora - 12 * 60000, agora }),
        "Servidor fora do ar. Mostrando os últimos dados que você viu (atualizados há 12 min).");
    assert.equal(C.textoAviso({ online: false, quandoCopia: null, agora }),
        "Sem internet. Alguns dados não puderam ser carregados.");
});

test("cache guarda e lê com a hora", () => {
    let t = 1000;
    const cache = C.criarCache(armazenamentoFalso(), () => t);
    assert.equal(cache.guardar("conexao:v1:/membros", "[1,2]"), true);
    t = 5000;
    assert.deepEqual(cache.ler("conexao:v1:/membros"), { quando: 1000, tipo: "application/json", corpo: "[1,2]" });
    assert.equal(cache.ler("conexao:v1:/nada"), null);
});

test("cache descarta cópia com mais de 7 dias e não guarda resposta enorme", () => {
    let t = 0;
    const arm = armazenamentoFalso();
    const cache = C.criarCache(arm, () => t);
    cache.guardar("conexao:v1:/a", "{}");
    t = 8 * 24 * 60 * 60 * 1000;
    assert.equal(cache.ler("conexao:v1:/a"), null);
    assert.equal(cache.guardar("conexao:v1:/b", "x".repeat(400 * 1024)), false);
});

test("cache tira as cópias mais velhas quando enche e não mexe em outras chaves", () => {
    let t = 0;
    const arm = armazenamentoFalso(6);
    arm.setItem("preferencia-do-site", "manter");
    const cache = C.criarCache(arm, () => t);
    for (let i = 0; i < 12; i++) { t = i; cache.guardar(`conexao:v1:/r${i}`, `{"i":${i}}`); }
    assert.ok(cache.ler("conexao:v1:/r11"));          // a mais nova está lá
    assert.equal(cache.ler("conexao:v1:/r0"), null);   // a mais velha saiu
    assert.equal(arm.getItem("preferencia-do-site"), "manter");
});
