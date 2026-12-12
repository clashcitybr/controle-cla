// ============================================================
// conexao.js — aviso de "servidor fora do ar" / "sem internet"
//
// Carregar logo depois do config.js (precisa do BACKEND_URL).
// Usado pelo controle-cla e pela liga (que carrega pelo endereço
// absoluto https://clashcitybr.github.io/controle-cla/conexao.js).
//
// O que faz:
// 1. Toda leitura (GET) que dá certo no backend fica guardada no
//    aparelho (localStorage), com a hora.
// 2. Se o backend não responder (ngrok/VM fora do ar) ou a pessoa
//    estiver sem internet, a página recebe a última cópia guardada
//    e aparece uma faixa no topo: "Servidor fora do ar · mostrando
//    dados de há 12 min".
// 3. Enquanto estiver fora, testa de novo a cada 1 min. Quando o
//    servidor volta, a faixa oferece "Atualizar".
//
// As páginas não precisam mudar nada: o fetch normal já passa por aqui.
// ============================================================
(function (raiz) {
    "use strict";

    const PREFIXO_CACHE = "conexao:v1:";
    const MAX_ENTRADAS = 40;
    const MAX_TAMANHO = 300 * 1024;          // não guarda respostas maiores que 300 KB
    const MAX_IDADE = 7 * 24 * 60 * 60 * 1000; // cópias com mais de 7 dias são descartadas
    const STATUS_FORA = new Set([502, 503, 504]);

    // ---------- regras (sem tela; testadas em testes/conexao.test.js) ----------

    // "agora mesmo", "há 1 min", "há 12 min", "há 2 h", "há 3 dias"
    function textoHaQuanto(ms) {
        const min = Math.floor(Math.max(0, ms) / 60000);
        if (min < 1) return "agora mesmo";
        if (min < 60) return `há ${min} min`;
        const h = Math.floor(min / 60);
        if (h < 24) return `há ${h} h`;
        const d = Math.floor(h / 24);
        return `há ${d} ${d === 1 ? "dia" : "dias"}`;
    }

    function ehDoBackend(url, backend) {
        if (!backend || !url) return false;
        return String(url).startsWith(String(backend).replace(/\/$/, "") + "/") || String(url) === backend;
    }

    // Chave do cache: só o caminho (+ busca) depois do BACKEND_URL,
    // para a cópia continuar valendo se o endereço do ngrok mudar.
    function chaveCache(url, backend) {
        return PREFIXO_CACHE + String(url).slice(String(backend).replace(/\/$/, "").length);
    }

    function criarCache(armazenamento, agora = () => Date.now()) {
        function entradas() {
            const lista = [];
            for (let i = 0; i < armazenamento.length; i++) {
                const k = armazenamento.key(i);
                if (!k || !k.startsWith(PREFIXO_CACHE)) continue;
                try { lista.push({ chave: k, quando: JSON.parse(armazenamento.getItem(k)).quando || 0 }); }
                catch (e) { lista.push({ chave: k, quando: 0 }); }
            }
            return lista.sort((a, b) => a.quando - b.quando);   // mais velha primeiro
        }
        function abrirEspaco(quantas) {
            for (const e of entradas().slice(0, quantas)) armazenamento.removeItem(e.chave);
        }
        return {
            guardar(chave, corpo, tipo) {
                if (typeof corpo !== "string" || corpo.length > MAX_TAMANHO) return false;
                const valor = JSON.stringify({ quando: agora(), tipo: tipo || "application/json", corpo });
                const sobra = entradas().length - MAX_ENTRADAS + 1;
                if (sobra > 0 && armazenamento.getItem(chave) === null) abrirEspaco(sobra);
                for (let tentativa = 0; tentativa < 3; tentativa++) {
                    try { armazenamento.setItem(chave, valor); return true; }
                    catch (e) { abrirEspaco(5); }   // armazenamento cheio: tira as mais velhas
                }
                return false;
            },
            ler(chave) {
                try {
                    const v = JSON.parse(armazenamento.getItem(chave));
                    if (!v || typeof v.corpo !== "string") return null;
                    if (agora() - v.quando > MAX_IDADE) { armazenamento.removeItem(chave); return null; }
                    return v;
                } catch (e) { return null; }
            }
        };
    }

    // Diz se a resposta (ou o erro) significa "não consegui falar com o servidor"
    function servidorFora(resposta, erro) {
        if (erro) return erro.name !== "AbortError";   // TypeError = rede/CORS/ngrok fora
        return !!resposta && STATUS_FORA.has(resposta.status);
    }

    // Texto da faixa
    function textoAviso({ online, quandoCopia, agora }) {
        const titulo = online ? "Servidor fora do ar" : "Sem internet";
        if (!quandoCopia) return `${titulo}. Alguns dados não puderam ser carregados.`;
        return `${titulo}. Mostrando os últimos dados que você viu (atualizados ${textoHaQuanto(agora - quandoCopia)}).`;
    }

    const regras = { textoHaQuanto, ehDoBackend, chaveCache, criarCache, servidorFora, textoAviso, PREFIXO_CACHE };

    // Em Node (testes) só exporta as regras
    if (typeof module !== "undefined" && module.exports) { module.exports = regras; return; }

    // ---------- no navegador ----------
    if (raiz.__conexaoInstalada || typeof raiz.fetch !== "function") return;
    raiz.__conexaoInstalada = true;

    const BACKEND = typeof BACKEND_URL !== "undefined" ? BACKEND_URL : raiz.BACKEND_URL;
    let armazenamento = null;
    try { armazenamento = raiz.localStorage; armazenamento.getItem("x"); } catch (e) { armazenamento = null; }
    const cache = armazenamento ? criarCache(armazenamento) : null;
    const fetchOriginal = raiz.fetch.bind(raiz);

    const estado = { fora: false, copiaMaisVelha: null, timerTeste: null, timerTexto: null, voltou: false };

    // ----- faixa -----
    function faixa() {
        let el = document.getElementById("aviso-conexao");
        if (el) return el;
        if (!document.body) return null;
        const estilo = document.createElement("style");
        estilo.textContent = `
            #aviso-conexao { position: fixed; left: 0; right: 0; bottom: 0; z-index: 99999;
                display: flex; gap: 10px; align-items: center; justify-content: center; flex-wrap: wrap;
                padding: 10px 14px calc(10px + env(safe-area-inset-bottom)); font: 600 14px/1.35 system-ui, sans-serif;
                color: #fff; background: #b3261e; box-shadow: 0 -4px 16px rgba(0,0,0,.35); text-align: center; }
            #aviso-conexao.voltou { background: #1e7d32; }
            #aviso-conexao button { font: inherit; border: 1px solid rgba(255,255,255,.7); background: transparent;
                color: #fff; border-radius: 999px; padding: 4px 12px; cursor: pointer; }
            #aviso-conexao button:hover { background: rgba(255,255,255,.15); }`;
        document.head.appendChild(estilo);
        el = document.createElement("div");
        el.id = "aviso-conexao";
        el.setAttribute("role", "status");
        el.setAttribute("aria-live", "polite");
        document.body.appendChild(el);
        return el;
    }

    function mostrar() {
        const el = faixa();
        if (!el) { document.addEventListener("DOMContentLoaded", mostrar, { once: true }); return; }
        el.classList.toggle("voltou", estado.voltou);
        el.textContent = "";
        const texto = document.createElement("span");
        texto.textContent = estado.voltou
            ? "O servidor voltou."
            : textoAviso({ online: navigator.onLine !== false, quandoCopia: estado.copiaMaisVelha, agora: Date.now() });
        const botao = document.createElement("button");
        botao.type = "button";
        botao.textContent = estado.voltou ? "Atualizar" : "Tentar de novo";
        botao.onclick = () => location.reload();
        el.append(texto, botao);
        // espaço no fim da página para a faixa não cobrir o rodapé
        document.body.style.paddingBottom = `${el.offsetHeight}px`;
    }

    function esconder() {
        const el = document.getElementById("aviso-conexao");
        if (el) el.remove();
        if (document.body) document.body.style.paddingBottom = "";
    }

    function marcarFora(quandoCopia) {
        if (quandoCopia) estado.copiaMaisVelha = Math.min(estado.copiaMaisVelha || Infinity, quandoCopia);
        estado.voltou = false;
        if (!estado.fora) {
            estado.fora = true;
            estado.timerTexto = setInterval(mostrar, 60 * 1000);   // "há X min" anda sozinho
            estado.timerTeste = setInterval(testarDeNovo, 60 * 1000);
        }
        mostrar();
    }

    function marcarVoltou() {
        if (!estado.fora) return;
        estado.fora = false;
        clearInterval(estado.timerTeste);
        clearInterval(estado.timerTexto);
        // Se a página mostrou cópia velha, oferece atualizar; senão some sozinha
        if (estado.copiaMaisVelha) { estado.voltou = true; mostrar(); }
        else esconder();
        estado.copiaMaisVelha = null;
    }

    async function testarDeNovo() {
        if (navigator.onLine === false) return mostrar();
        try {
            const r = await fetchOriginal(`${BACKEND}/vapid-public-key`, { headers: { "ngrok-skip-browser-warning": "true" }, cache: "no-store" });
            if (!servidorFora(r)) marcarVoltou();
        } catch (e) { mostrar(); }
    }

    raiz.addEventListener("offline", () => { if (estado.fora) mostrar(); });
    raiz.addEventListener("online", () => { if (estado.fora) testarDeNovo(); });

    function respostaDaCopia(copia) {
        return new Response(copia.corpo, {
            status: 200,
            headers: { "Content-Type": copia.tipo, "X-Conexao-Copia": String(copia.quando) }
        });
    }

    // ----- o fetch que as páginas usam -----
    raiz.fetch = async function (entrada, opcoes) {
        const url = typeof entrada === "string" ? entrada : (entrada && entrada.url) || String(entrada);
        if (!ehDoBackend(url, BACKEND)) return fetchOriginal(entrada, opcoes);

        const metodo = String((opcoes && opcoes.method) || (entrada && entrada.method) || "GET").toUpperCase();
        const leitura = metodo === "GET";
        const chave = chaveCache(url, BACKEND);

        let resposta;
        try {
            resposta = await fetchOriginal(entrada, opcoes);
        } catch (erro) {
            if (!servidorFora(null, erro)) throw erro;
            const copia = leitura && cache ? cache.ler(chave) : null;
            marcarFora(copia && copia.quando);
            if (copia) return respostaDaCopia(copia);
            throw erro;
        }

        if (servidorFora(resposta)) {
            const copia = leitura && cache ? cache.ler(chave) : null;
            marcarFora(copia && copia.quando);
            return copia ? respostaDaCopia(copia) : resposta;
        }

        marcarVoltou();
        const tipo = resposta.headers.get("Content-Type") || "";
        if (leitura && cache && resposta.ok && tipo.includes("json")) {
            resposta.clone().text().then(corpo => cache.guardar(chave, corpo, tipo)).catch(() => {});
        }
        return resposta;
    };

    raiz.Conexao = regras;
})(typeof window !== "undefined" ? window : globalThis);
