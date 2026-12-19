// Tela Assistente. Duas abas:
//   Radar: avisos prontos e já em ordem de importância (o que vence, imprevistos, parcelas, metas), calculados no aparelho (radar.js).
//   Perguntar: conversa para quem quer investigar um assunto (analise.js).
// O Radar mostra a resposta primeiro, de onde ela veio ("Porque") e o próximo passo em um toque. Nada muda sozinho:
// as ações que alteram dados (marcar paga) podem ser desfeitas, e qualquer aviso pode ser dispensado por alguns dias.

import { $, h } from "./util.js";
import { icone } from "./icones.js";
import { reais, mesCurto, somarMeses } from "./util.js";
import { responder, simularQuitacao, SUGESTOES_INICIAIS } from "./analise.js";
import { gerarRadar, GRUPO } from "./radar.js";
import { hojeIso, somarDias } from "./periodos.js";
import { esqueletoPagina } from "./esqueleto.js";

const CHAVE_DISPENSADOS = "conexoes:assistente:dispensados";
const DIAS_DISPENSA = 7;
const MAX_BOM_SABER = 3;

let dados = { contas: [], meses: {}, gastos: [], invest: { movs: [], metas: [] } };
const pronto = { contas: false, meses: false, gastos: false };
let radar = null;            // resultado de gerarRadar; null enquanto os dados não chegaram
let aba = "radar";
let mensagens = [];          // { de: "eu" | "bot", txt?, resp? }
let pensando = false;
let ctx = {};
const abertos = new Set();   // avisos com "Ver os números" aberto
const pagando = new Set();   // contas sendo marcadas agora (evita toque duplo)
let recentes = [];           // { texto, desfazer }: o que acabou de acontecer, com Desfazer
let verMais = false;
let agendado = false;
let ultimoResumo = "";

// Avisos dispensados: { [idDoAviso]: "AAAA-MM-DD" até quando ficam escondidos }. Vale só neste aparelho.
function lerDispensados() {
  try { const o = JSON.parse(localStorage.getItem(CHAVE_DISPENSADOS) || "{}"); return o && typeof o === "object" ? o : {}; } catch { return {}; }
}
let dispensados = lerDispensados();
function salvarDispensados() {
  const hoje = hojeIso();
  for (const [id, ate] of Object.entries(dispensados)) if (ate < hoje) delete dispensados[id];
  try { localStorage.setItem(CHAVE_DISPENSADOS, JSON.stringify(dispensados)); } catch { /* sem armazenamento: vale só nesta sessão */ }
}
const estaDispensado = (id) => !!dispensados[id] && dispensados[id] >= hojeIso();
const visiveis = () => (radar ? radar.insights : []).filter((i) => !estaDispensado(i.id));

// contexto: { irPara(pagina), novoPeriodo(), marcarPaga(periodoId, contaId, paga), aviso(msg), aoResumo({ n, alerta }) }
export function configurar(contexto) {
  ctx = contexto || {};
  $("chat-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const campo = $("chat-texto");
    const txt = campo.value.trim();
    if (!txt) return;
    campo.value = "";
    perguntar(txt);
  });
  document.querySelectorAll("#pagina-assistente [data-aba]").forEach((b) => b.addEventListener("click", () => definirAba(b.dataset.aba)));
  renderizar();
  renderizarRadar();
}

function definirAba(nome) {
  aba = nome;
  document.querySelectorAll("#pagina-assistente [data-aba]").forEach((b) => {
    const on = b.dataset.aba === nome;
    b.classList.toggle("ativo", on);
    b.setAttribute("aria-selected", String(on));
  });
  $("as-radar").hidden = nome !== "radar";
  $("as-perguntar").hidden = nome !== "perguntar";
  if (nome === "perguntar") renderizar();
}

export function receberContas(l) { dados = { ...dados, contas: l || [] }; pronto.contas = true; agendar(); }
export function receberMeses(m) { dados = { ...dados, meses: m || {} }; pronto.meses = true; agendar(); }
export function receberGastos(l) { dados = { ...dados, gastos: l || [] }; pronto.gastos = true; agendar(); }
export function receberInvestimentos(l) { dados = { ...dados, invest: { ...dados.invest, movs: l || [] } }; agendar(); }
// A fatura dos imprevistos mudou (dias ou ajustes): os avisos e as respostas usam a fatura de hoje.
export function receberFatura() { agendar(); }
export function receberMetas(l) { dados = { ...dados, invest: { ...dados.invest, metas: l || [] } }; agendar(); }
export function limpar() {
  dados = { contas: [], meses: {}, gastos: [], invest: { movs: [], metas: [] } };
  pronto.contas = pronto.meses = pronto.gastos = false;
  radar = null; mensagens = []; pensando = false; recentes = []; abertos.clear(); pagando.clear(); verMais = false;
  dispensados = {}; salvarDispensados();
  ultimoResumo = "";
  avisarResumo();
  renderizar(); renderizarRadar();
}
export function aoAbrir() { recentes = []; recalcular(); renderizar(); }

// Vários observadores chegam em sequência: junta tudo em um único cálculo.
function agendar() {
  if (agendado) return;
  agendado = true;
  queueMicrotask(recalcular);
}

function recalcular() {
  agendado = false;
  if (!(pronto.contas && pronto.meses && pronto.gastos)) radar = null;
  else {
    try { radar = gerarRadar(dados, hojeIso()); }
    catch (e) { console.error(e); radar = { vazio: false, insights: [], linha: "", periodo: null, falhou: true }; }
  }
  avisarResumo();
  renderizarRadar();
}

// Quantos avisos pedem atenção: vira o ponto no menu e o número na aba Radar.
function avisarResumo() {
  const v = visiveis().filter((i) => GRUPO(i) === "atencao");
  const r = { n: v.length, alerta: v.some((i) => i.tom === "alerta") };
  const chave = `${r.n}:${r.alerta}`;
  if (chave === ultimoResumo) return;
  ultimoResumo = chave;
  const el = $("as-n");
  if (el) { el.hidden = !r.n; el.textContent = String(r.n); }
  if (ctx.aoResumo) ctx.aoResumo(r);
}

export function perguntar(txt) {
  if (pensando) return;
  mensagens.push({ de: "eu", txt });
  pensando = true;
  renderizar(true);
  // Uma pausa curta deixa a conversa mais natural; os cálculos em si são instantâneos.
  setTimeout(() => {
    let resp;
    try { resp = responder(txt, dados); }
    catch (e) { console.error(e); resp = { titulo: "Algo deu errado", blocos: [{ t: "p", txt: "Não consegui calcular isso agora. Tente outra pergunta." }], sugestoes: SUGESTOES_INICIAIS }; }
    mensagens.push({ de: "bot", resp });
    pensando = false;
    renderizar(true);
  }, 450);
}

const COR_CAT = ["var(--cat-2)", "var(--cat-3)", "var(--cat-1)", "var(--cat-4)", "var(--cat-5, var(--cat-2))"];
const mesesTxt = (n) => `${n} ${n === 1 ? "mês" : "meses"}`;
const titulo = (t) => (t ? h("div", { class: "ch-sub" }, t) : null);

function bloco(b) {
  switch (b.t) {
    case "p": return h("p", { class: "ch-p" }, b.txt);
    case "dica": return h("div", { class: `ch-dica ${b.tom || "info"}` }, h("span", { class: "ch-dica-ico", "aria-hidden": "true" }, b.tom === "alerta" ? "!" : b.tom === "ok" ? "✓" : "i"), h("span", {}, b.txt));
    case "kpis": return h("div", { class: "ch-kpis", style: `--n:${b.itens.length}` }, b.itens.map((k) =>
      h("div", { class: `ch-kpi ${k.tom || "neutro"}` }, h("small", {}, k.rotulo), h("strong", {}, k.valor), k.nota ? h("span", {}, k.nota) : null)));
    case "anel": return blocoAnel(b);
    case "pilha": return blocoPilha(b);
    case "ranking": return h("div", { class: "ch-bloco" }, titulo(b.titulo), h("ul", { class: "ch-rank" }, b.itens.map((i, k) =>
      h("li", {}, h("div", { class: "ch-l-topo" }, h("span", { class: "ch-l-nome" }, i.rotulo), h("span", { class: `ch-l-valor ${i.tom || ""}` }, i.texto)),
        h("div", { class: `ch-barra ${i.tom || ""}` }, h("span", { style: `--w:${i.pct}%; --d:${k * 70}ms` }))))));
    case "colunas": return blocoColunas(b);
    case "tempo": return h("div", { class: "ch-bloco" }, titulo(b.titulo), h("ol", { class: "ch-tempo" }, b.itens.map((i) =>
      h("li", {}, h("span", { class: "ch-ponto" }, i.quando),
        h("div", { class: "ch-t-corpo" }, h("strong", {}, i.titulo), h("span", {}, i.nota),
          typeof i.pct === "number" ? h("div", { class: "ch-prog" }, h("div", { class: "ch-barra" }, h("span", { style: `--w:${i.pct}%` })), h("small", {}, i.rotuloPct || `${i.pct}%`)) : null)))));
    case "chips": return h("div", { class: "ch-bloco" }, titulo(b.titulo), h("div", { class: "ch-etiquetas" }, b.itens.map((i) => h("span", { class: `ch-etq ${i.tom || ""}` }, i.txt))));
    case "detalhes": return h("details", { class: "ch-detalhes" }, h("summary", {}, b.titulo), ...b.blocos.map(bloco));
    case "simulador": return blocoSimulador(b);
    default: return null;
  }
}

function blocoAnel(b) {
  const R = 38, C = 2 * Math.PI * R;
  return h("div", { class: "ch-anel-caixa" },
    h("div", { class: "ch-anel", html:
      `<svg viewBox="0 0 100 100" role="img" aria-label="${b.centro} ${b.sub}"><circle cx="50" cy="50" r="${R}" class="ch-anel-fundo"/><circle cx="50" cy="50" r="${R}" class="ch-anel-valor" stroke-dasharray="${C.toFixed(1)}" style="--c:${C.toFixed(1)}; --f:${(C * (1 - Math.min(100, b.pct) / 100)).toFixed(1)}" transform="rotate(-90 50 50)"/></svg>
       <div class="ch-anel-txt"><strong>${b.centro}</strong><small>${b.sub}</small></div>` }),
    b.titulo ? h("div", { class: "ch-anel-leg" }, h("small", {}, "Período"), h("strong", {}, b.titulo)) : null);
}

function blocoPilha(b) {
  const total = b.itens.reduce((s, i) => s + i.valor, 0) || 1;
  const info = h("div", { class: "ch-pilha-info" }, "Toque numa parte para ver o valor");
  const segs = b.itens.map((i, k) => {
    const pct = Math.round((i.valor / total) * 100);
    const seg = h("button", {
      type: "button", class: "ch-seg", style: `flex:${i.valor}; --cor:${COR_CAT[k % COR_CAT.length]}; --d:${k * 90}ms`, "aria-label": `${i.nome} ${i.texto}`,
      onclick: () => { info.textContent = `${i.nome}: ${i.texto} (${pct}%)`; segs.forEach((x) => x.classList.toggle("on", x === seg)); }
    });
    return seg;
  });
  return h("div", { class: "ch-bloco" }, titulo(b.titulo),
    h("div", { class: "ch-pilha" }, ...segs),
    h("ul", { class: "ch-legenda" }, b.itens.map((i, k) =>
      h("li", {}, h("i", { style: `background:${COR_CAT[k % COR_CAT.length]}` }), h("span", {}, i.nome), h("b", {}, `${Math.round((i.valor / total) * 100)}%`)))),
    info);
}

function blocoColunas(b) {
  const max = Math.max(...b.itens.map((i) => i.valor), b.limite ? b.limite.valor : 0, 1);
  const info = h("div", { class: "ch-colunas-info" }, "");
  const cols = b.itens.map((i, k) => {
    const col = h("button", {
      type: "button", class: `ch-col ${i.tom || ""}${i.atual ? " atual" : ""}`, "aria-label": `${i.rotulo}: ${i.texto}`,
      onclick: () => { info.textContent = `${i.detalhe || i.rotulo} · ${i.texto}${i.extra ? ` (${i.extra})` : ""}`; cols.forEach((x) => x.classList.toggle("on", x === col)); }
    }, h("span", { class: "ch-col-valor" }, i.texto.replace("R$ ", "").replace(/,00$/, "")),
      h("span", { class: "ch-col-barra", style: `--h:${Math.max(3, Math.round((i.valor / max) * 100))}%; --d:${k * 60}ms` }),
      h("span", { class: "ch-col-rot" }, i.rotulo));
    return col;
  });
  const ultima = cols[cols.length - 1];
  const ult = b.itens[b.itens.length - 1];
  info.textContent = `${ult.detalhe || ult.rotulo} · ${ult.texto}${ult.extra ? ` (${ult.extra})` : ""}`;
  if (ultima) ultima.classList.add("on");
  return h("div", { class: "ch-bloco" }, titulo(b.titulo),
    h("div", { class: "ch-colunas" },
      b.limite ? h("div", { class: "ch-limite", style: `bottom:calc(var(--rot-h) + (100% - var(--rot-h) - var(--val-h)) * ${(b.limite.valor / max).toFixed(3)})` }, h("span", {}, `${b.limite.rotulo} ${reais(b.limite.valor)}`)) : null,
      ...cols),
    info);
}

function blocoSimulador(b) {
  let extra = b.extra;
  const saida = h("div", { class: "ch-sim-saida" });
  const rotulo = h("strong", { class: "ch-sim-valor" });
  const faixa = h("input", { type: "range", min: "0", max: String(b.max), step: String(b.passo), value: String(extra), "aria-label": "Valor a mais por mês" });
  function calcular() {
    extra = Number(faixa.value);
    rotulo.textContent = extra ? `+ ${reais(extra)} por mês` : "Sem valor extra";
    const sem = simularQuitacao(b.ativas, 0), com = simularQuitacao(b.ativas, extra);
    const base = com.base || 1;
    const cen = [
      { r: "Calendário atual", m: com.base, tom: "base", n: "paga cada parcela até o fim" },
      { r: "Reaproveitando parcelas", m: sem.meses, tom: "meio", n: "passa a parcela que acaba para a próxima" },
      ...(extra ? [{ r: `Com ${reais(extra)} a mais`, m: com.meses, tom: "bom", n: "valor extra na dívida de menor saldo" }] : [])
    ];
    const ganho = com.base - com.meses;
    saida.replaceChildren(
      h("ul", { class: "ch-cen" }, cen.map((c) => h("li", { class: c.tom },
        h("div", { class: "ch-l-topo" }, h("span", { class: "ch-l-nome" }, c.r), h("span", { class: "ch-l-valor" }, mesesTxt(c.m))),
        h("div", { class: "ch-barra" }, h("span", { style: `--w:${Math.round((c.m / base) * 100)}%` })),
        h("small", {}, c.n)))),
      h("div", { class: `ch-dica ${ganho > 0 ? "ok" : "info"}` }, h("span", { class: "ch-dica-ico", "aria-hidden": "true" }, ganho > 0 ? "✓" : "i"),
        h("span", {}, ganho > 0
          ? `Você fica livre ${mesesTxt(ganho)} antes, em ${mesCurto(somarMeses(b.hoje, com.meses - 1))}.`
          : `Livre em ${mesCurto(somarMeses(b.hoje, com.meses - 1))}. Arraste para ver o efeito de pagar mais.`)));
  }
  faixa.addEventListener("input", calcular);
  calcular();
  return h("div", { class: "ch-bloco ch-sim" }, titulo(b.titulo), rotulo, faixa,
    h("div", { class: "ch-faixa-lim" }, h("span", {}, "R$ 0"), h("span", {}, reais(b.max))), saida,
    h("p", { class: "ch-nota" }, "Sem juros cadastrados, o total pago não muda: o ganho é ficar livre antes."));
}

function chips(lista) {
  return h("div", { class: "ch-chips" }, lista.map((t) =>
    h("button", { type: "button", class: "ch-chip", disabled: pensando, onclick: () => perguntar(t) }, t)));
}

function mensagem(m, ehUltima) {
  if (m.de === "eu") return h("div", { class: "ch-msg eu" }, h("div", { class: "ch-balao" }, m.txt));
  return h("div", { class: "ch-msg bot" },
    h("div", { class: "ch-avatar", html: icone("infinito", 18) }),
    h("div", { class: "ch-corpo" },
      h("div", { class: "ch-balao" }, h("strong", { class: "ch-titulo" }, m.resp.titulo), ...m.resp.blocos.map(bloco)),
      ehUltima && m.resp.sugestoes && m.resp.sugestoes.length ? chips(m.resp.sugestoes) : null));
}


function renderizar(rolar) {
  const caixa = $("chat-msgs");
  if (!caixa) return;
  const ultimaBot = mensagens.map((m) => m.de).lastIndexOf("bot");
  const nos = [];
  if (!mensagens.length) {
    nos.push(h("div", { class: "ch-msg bot" },
      h("div", { class: "ch-avatar", html: icone("infinito", 18) }),
      h("div", { class: "ch-corpo" },
        h("div", { class: "ch-balao" },
          h("strong", { class: "ch-titulo" }, "Pergunte sobre as finanças de vocês"),
          h("p", { class: "ch-p" }, "Respondo sobre vencimentos, imprevistos, dívidas e comparações entre períodos, e simulo quanto você economiza de tempo pagando a mais. Toque num assunto ou escreva do seu jeito."),
          h("p", { class: "ch-p ch-nota" }, "Tudo é calculado aqui no aparelho. Nenhum dado seu sai do app.")),
        chips(SUGESTOES_INICIAIS))));
  } else {
    mensagens.forEach((m, i) => nos.push(mensagem(m, i === ultimaBot && !pensando)));
  }
  if (pensando) {
    nos.push(h("div", { class: "ch-msg bot" },
      h("div", { class: "ch-avatar", html: icone("infinito", 18) }),
      h("div", { class: "ch-corpo" }, h("div", { class: "ch-balao digitando", "aria-label": "Digitando" }, h("i", {}), h("i", {}), h("i", {})))));
  }
  caixa.replaceChildren(...nos);
  $("chat-enviar").disabled = pensando;
  if (rolar) {
    const ultimo = caixa.lastElementChild;
    if (ultimo) requestAnimationFrame(() => ultimo.scrollIntoView({ block: "start", behavior: "smooth" }));
  }
}

// ---------- Radar ----------
const MARCA = { alerta: "!", atencao: "!", info: "i", ok: "✓" };
const maiuscula = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const dataHoje = () => maiuscula(new Date().toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" }));

function executar(a) {
  if (a.tipo === "ir" && ctx.irPara) ctx.irPara(a.alvo);
  else if (a.tipo === "periodo" && ctx.novoPeriodo) ctx.novoPeriodo();
}

function dispensar(i) {
  dispensados[i.id] = somarDias(hojeIso(), DIAS_DISPENSA);
  salvarDispensados();
  recentes.unshift({ texto: `Aviso dispensado por ${DIAS_DISPENSA} dias: ${i.titulo}`, desfazer: () => { delete dispensados[i.id]; salvarDispensados(); avisarResumo(); } });
  recentes = recentes.slice(0, 3);
  avisarResumo();
  renderizarRadar();
}

function restaurarDispensados() {
  dispensados = {};
  salvarDispensados();
  avisarResumo();
  renderizarRadar();
}

// Marca a conta como paga na hora e deixa o Desfazer à vista (é a única coisa que o Radar altera, e só com um toque seu).
function pagar(a) {
  const k = `${a.periodoId}:${a.contaId}`;
  if (pagando.has(k) || !ctx.marcarPaga) return;
  pagando.add(k);
  const linha = { texto: `${a.nome} marcada como paga`, desfazer: () => Promise.resolve(ctx.marcarPaga(a.periodoId, a.contaId, false)).catch(falhaSalvar) };
  recentes.unshift(linha);
  recentes = recentes.slice(0, 3);
  renderizarRadar();
  Promise.resolve(ctx.marcarPaga(a.periodoId, a.contaId, true))
    .catch((e) => { falhaSalvar(e); recentes = recentes.filter((x) => x !== linha); })
    .finally(() => { pagando.delete(k); renderizarRadar(); });
}
function falhaSalvar(e) { console.error(e); if (ctx.aviso) ctx.aviso("Não foi possível salvar. Confira a conexão."); }

function alternar(i) {
  if (abertos.has(i.id)) abertos.delete(i.id); else abertos.add(i.id);
  const atual = $("as-radar").querySelector(`[data-id="${CSS.escape(i.id)}"]`);
  if (!atual) return renderizarRadar();
  const novo = cartao(i);
  atual.replaceWith(novo);
  const b = novo.querySelector(".as-alternar");
  if (b) b.focus();
}

function linhaItem(it) {
  const a = it.acao;
  return h("li", {},
    h("div", { class: "as-item-txt" }, h("strong", {}, it.texto), h("span", {}, it.sub)),
    a ? h("button", {
      type: "button", class: "as-btn contorno", disabled: pagando.has(`${a.periodoId}:${a.contaId}`),
      "aria-label": `Marcar ${a.nome} como paga`, onclick: () => pagar(a)
    }, "Marcar paga") : null);
}

function cartao(i) {
  const aberto = abertos.has(i.id);
  let mais = null;
  if (aberto) {
    const ev = i.evidencia ? i.evidencia() : null;
    mais = h("div", { class: "as-mais" },
      h("p", { class: "as-porque" }, h("b", {}, "Porque: "), i.porque),
      ...(ev || []).map(bloco).filter(Boolean));
  }
  return h("article", { class: `cartao as-card ${i.tom}`, "data-id": i.id },
    h("div", { class: "as-card-topo" },
      h("span", { class: "as-marca", "aria-hidden": "true" }, MARCA[i.tom] || "i"),
      h("div", { class: "as-card-txt" }, h("h3", { class: "as-titulo" }, i.titulo), i.detalhe ? h("p", { class: "as-detalhe" }, i.detalhe) : null)),
    i.itens && i.itens.length ? h("ul", { class: "as-itens" }, i.itens.map(linhaItem)) : null,
    h("div", { class: "as-acoes" },
      i.acao ? h("button", { type: "button", class: "as-btn primario", onclick: () => executar(i.acao) }, i.acao.rotulo) : null,
      h("button", { type: "button", class: "as-btn sutil as-alternar", "aria-expanded": String(aberto), onclick: () => alternar(i) },
        aberto ? "Ocultar" : i.evidencia ? "Ver os números" : "Por quê?"),
      h("button", { type: "button", class: "as-btn sutil as-dispensar", "aria-label": `Dispensar por ${DIAS_DISPENSA} dias: ${i.titulo}`, onclick: () => dispensar(i) }, "Dispensar")),
    mais);
}

function heroRadar(atencao) {
  const n = atencao.length;
  const tom = atencao.some((i) => i.tom === "alerta") ? "alerta" : n ? "atencao" : "ok";
  const titulo = n ? (n === 1 ? "1 coisa pede atenção" : `${n} coisas pedem atenção`) : "Tudo em ordem";
  const linha = radar.linha ? (n ? maiuscula(radar.linha) : `Nada urgente. ${maiuscula(radar.linha)}`) : (n ? "" : "Nada pede atenção agora.");
  return h("section", { class: `cartao as-hero ${tom}` },
    h("span", { class: "as-hero-ico", "aria-hidden": "true" }, tom === "ok" ? "✓" : "!"),
    h("div", { class: "as-hero-txt" },
      h("small", {}, radar.periodo ? `${dataHoje()} · período ${radar.periodo}` : dataHoje()),
      h("h2", {}, titulo),
      linha ? h("p", {}, linha) : null));
}

function linhaRecente(r) {
  return h("div", { class: "as-recente", role: "status" },
    h("span", { class: "as-recente-ico", html: icone("check", 16) }),
    h("span", { class: "as-recente-txt" }, r.texto),
    h("button", { type: "button", class: "as-btn sutil", onclick: () => { recentes = recentes.filter((x) => x !== r); r.desfazer(); renderizarRadar(); } }, "Desfazer"));
}

function vazioRadar() {
  return h("div", { class: "cartao as-vazio" },
    h("div", { class: "ch-avatar as-vazio-ico", html: icone("infinito", 24) }),
    h("h2", {}, "O Radar começa quando houver contas"),
    h("p", { class: "ch-p" }, "Cadastre as contas e um período em Contas. Daí eu aviso o que vence, se os imprevistos estão no ritmo, quando uma parcela termina e como estão as metas."),
    h("button", { type: "button", class: "as-btn primario", onclick: () => ctx.irPara && ctx.irPara("contas") }, "Cadastrar contas"));
}

function renderizarRadar() {
  const caixa = $("as-radar");
  if (!caixa) return;
  if (!radar) { caixa.replaceChildren(esqueletoPagina()); return; }
  if (radar.vazio) { caixa.replaceChildren(vazioRadar()); return; }
  if (radar.falhou) {
    caixa.replaceChildren(h("div", { class: "cartao as-vazio" }, h("h2", {}, "Não consegui montar o Radar agora"), h("p", { class: "ch-p" }, "Você ainda pode usar a aba Perguntar.")));
    return;
  }
  const vis = visiveis();
  const atencao = vis.filter((i) => GRUPO(i) === "atencao");
  const saber = vis.filter((i) => GRUPO(i) === "saber");
  const ocultos = radar.insights.length - vis.length;
  const nos = [heroRadar(atencao), ...recentes.map(linhaRecente)];
  if (atencao.length) nos.push(h("div", { class: "ch-sub as-secao" }, "Precisa de atenção"), ...atencao.map(cartao));
  if (saber.length) {
    const mostrar = verMais ? saber : saber.slice(0, MAX_BOM_SABER);
    nos.push(h("div", { class: "ch-sub as-secao" }, atencao.length ? "Bom saber" : "De olho"), ...mostrar.map(cartao));
    if (saber.length > MAX_BOM_SABER) {
      nos.push(h("button", { type: "button", class: "as-btn sutil as-mais-btn", onclick: () => { verMais = !verMais; renderizarRadar(); } },
        verMais ? "Mostrar menos" : `Ver mais ${saber.length - MAX_BOM_SABER}`));
    }
  }
  if (ocultos) nos.push(h("button", { type: "button", class: "as-btn sutil as-mais-btn", onclick: restaurarDispensados }, `Mostrar ${ocultos} ${ocultos === 1 ? "aviso dispensado" : "avisos dispensados"}`));
  nos.push(h("p", { class: "ch-nota as-rodape" }, "Avisos calculados neste aparelho com o que vocês cadastraram. São estimativas para ajudar a decidir, não orientação financeira."));
  caixa.replaceChildren(...nos);
}
