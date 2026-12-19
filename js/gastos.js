// Módulo Teto de gastos: lançamentos de gastos imprevistos e saldo do teto do período.
//
// Gasto: { id, valorCentavos, descricao, data: "AAAA-MM-DD" }
// Sem fatura, o período (por exemplo 20/10 a 19/11) é o mesmo de Contas e o teto vem do período (periodos.js).
// Com a fatura ligada (dia de fechamento e de vencimento), a tela anda de fatura em fatura (por exemplo 26/11 a 25/12,
// vence 05/01). Em ambos os casos o gasto é a soma dos lançamentos com data dentro do ciclo.

import { estadoVazio } from "./vazio.js";
import { $, h, reais, animarValor, animarLargura, paraCampo, parseReais, somarMeses } from "./util.js";
import { icone } from "./icones.js";
import { diaDaSemana, DIAS_SEMANA } from "./calendario.js";
import {
  hojeIso, somarDias, somarMesesData, dataCurta, rotuloPeriodo, listaPeriodos, periodoContem,
  periodoSeguinte, selecao, resolverSelecionado, resumoTetoPeriodo, gastosDoPeriodo,
  totalGastosDoPeriodo, navegacaoPeriodos, cicloDeFatura, listaFaturas, fatura
} from "./periodos.js";
import { esqueletoPagina } from "./esqueleto.js";

export const resumoTeto = resumoTetoPeriodo;

// contexto: { obterBackend, obterCasaId, aviso, editarTeto(fatura | null), novoPeriodo(), editarPeriodo(p), aoPeriodo(), aoResumo(resumo | null) }
export function configurarGastos(contexto) {
  let meses = {};
  let gastos = [];
  const pronto = { meses: false, gastos: false };
  let alvo = null; // gasto aberto na folha (null = novo)
  const selFatura = { id: null }; // fatura escolhida (a seleção de período é a mesma de Contas)
  let faturaAlvo = null; // fatura cujo fechamento está sendo mudado

  const backend = () => contexto.obterBackend();
  const casa = () => contexto.obterCasaId();
  const periodos = () => listaPeriodos(meses);
  // Ciclos da tela: as faturas, com a fatura ligada; senão, os períodos de Contas.
  const ciclos = () => (cicloDeFatura() ? listaFaturas(periodos(), gastos) : periodos());

  function selecionado(lista) {
    if (!cicloDeFatura()) return resolverSelecionado(lista);
    let f = lista.find((x) => x.id === selFatura.id);
    if (!f) {
      f = lista.find((x) => periodoContem(x, hojeIso())) || lista[lista.length - 1] || null;
      selFatura.id = f ? f.id : null;
    }
    return f;
  }

  const falha = (e) => { console.error(e); contexto.aviso("Não foi possível salvar. Confira a conexão e as regras do Firestore."); };
  const executar = (fn) => Promise.resolve().then(fn).catch(falha);

  function escolher(id) {
    if (cicloDeFatura()) { selFatura.id = id; renderizar(); return; }
    selecao.id = id;
    renderizar();
    if (contexto.aoPeriodo) contexto.aoPeriodo();
  }

  function renderizar() {
    const caixa = $("gt-conteudo");
    if (!caixa) return;
    if (!pronto.meses || !pronto.gastos) {
      caixa.replaceChildren(esqueletoPagina());
      contexto.aoResumo(null);
      return;
    }
    const lista = ciclos();
    const p = selecionado(lista);
    const hoje = lista.find((x) => periodoContem(x, hojeIso()));
    contexto.aoResumo(hoje ? resumoTetoPeriodo(hoje, periodos(), gastos) : { semPeriodo: true });
    const nav = cicloDeFatura()
      ? navegacaoPeriodos({
        periodos: lista, sel: p, aoEscolher: escolher, aoEditar: abrirDatasFatura,
        textos: {
          nome: "fatura", artigo: "a", proximo: "Próxima fatura", editar: "Editar datas da fatura",
          dica: (f) => `${periodoContem(f, hojeIso()) ? "Fatura aberta" : hojeIso() < f.inicio ? "Fatura futura" : "Fatura fechada"} · vence ${dataCurta(f.vence)}`
        }
      })
      : navegacaoPeriodos({
        periodos: lista, sel: p, aoEscolher: escolher,
        aoNovo: () => contexto.novoPeriodo(), aoEditar: (x) => contexto.editarPeriodo(x)
      });
    if (!p) { caixa.replaceChildren(nav); return; }
    const r = resumoTetoPeriodo(p, periodos(), gastos);
    caixa.replaceChildren(nav, resumo(r), acoes(p), ...excesso(r, lista), lista_(p));
  }

  function resumo(r) {
    const meta = (rotulo, valor) => h("div", { class: "rd-item" }, h("small", {}, rotulo), h("strong", {}, valor));
    const valor = h("div", { class: "rd-valor" });
    animarValor(valor, "teto-hero", Math.abs(r.restante));
    const preenchido = h("span", {});
    animarLargura(preenchido, "teto-hero", r.pct);
    return h("div", { class: "cartao resumo-div" + (r.estourou ? " estourou" : "") },
      h("div", { class: "rd-rotulo" }, r.estourou ? "Passou do limite em" : "Ainda dá para gastar"),
      valor,
      h("div", { class: "barra", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(r.pct), "aria-label": "Quanto do limite já foi usado" },
        preenchido),
      h("div", { class: "rd-meta" },
        meta("Limite", reais(r.teto)),
        meta(`Gasto · ${r.teto > 0 ? Math.round((r.gasto / r.teto) * 100) : 0}%`, reais(r.gasto)),
        meta("Vence", r.vence ? dataCurta(r.vence) : "não definido"),
        r.porDia !== null ? meta(`Por dia até o fim ${cicloDeFatura() ? "da fatura" : "do período"}`, reais(r.porDia)) : null));
  }

  function acoes(p) {
    return h("div", { class: "gt-acoes" },
      h("button", { class: "btn primario", type: "button", onclick: () => abrirGasto(null) }, "+ Lançar gasto"),
      h("button", { class: "btn gt-editar", type: "button", onclick: () => contexto.editarTeto(p.fatura ? p : null) },
        h("span", { class: "gt-editar-ico", html: icone("editar", 16) }), "Editar limite"));
  }

  // Período logo depois do atual: o que já existe ou, se não existir, o que seria criado.
  function proximoDe(p, lista) {
    const real = lista.find((q) => q.inicio > p.fim);
    return real || { id: null, ...periodoSeguinte(p) };
  }

  // Excesso do teto: leva o que passou do teto para o período seguinte (vira um gasto lá, no primeiro dia).
  function excesso(r, lista) {
    const p = r.p;
    const prox = proximoDe(p, lista);
    const nomeProx = rotuloPeriodo(prox);
    const levado = gastos.find((g) => g.excessoDe === p.id);
    if (r.estourou) {
      return [h("button", { class: "btn-sutil gt-excesso", type: "button", onclick: () => levarExcesso(p, prox, r.gasto - r.teto, levado) },
        levado ? `Atualizar o excesso levado para ${nomeProx} (${reais(r.gasto - r.teto)})` : `Levar o excesso de ${reais(r.gasto - r.teto)} para ${nomeProx}`)];
    }
    if (levado) {
      return [h("button", { class: "btn-sutil gt-excesso", type: "button", onclick: () => desfazerExcesso(levado) },
        `Desfazer o excesso levado para ${nomeProx}`)];
    }
    return [];
  }

  function levarExcesso(p, prox, valor, levado) {
    const dados = { valorCentavos: valor, descricao: `Excesso de ${rotuloPeriodo(p)}`, data: prox.inicio, excessoDe: p.id };
    contexto.aviso(`Excesso levado para ${rotuloPeriodo(prox)}`);
    executar(() => backend().salvarGasto(casa(), levado ? levado.id : null, dados));
  }

  function desfazerExcesso(levado) {
    contexto.aviso("Excesso desfeito");
    executar(() => backend().excluirGasto(casa(), levado.id));
  }

  // Move um gasto para o ciclo seguinte (período ou fatura), no mesmo dia do mês seguinte (ou na ponta do ciclo, se não couber).
  function destinoDoGasto(g) {
    const lista = ciclos();
    const atual = lista.find((q) => periodoContem(q, g.data));
    const prox = atual ? proximoDe(atual, lista) : null;
    let data = somarMesesData(g.data, 1);
    if (prox && !periodoContem(prox, data)) data = data < prox.inicio ? prox.inicio : prox.fim;
    return { data, prox };
  }

  function moverParaProximoPeriodo() {
    if (!alvo) return;
    const g = alvo;
    const { data, prox } = destinoDoGasto(g);
    fechar();
    contexto.aviso(prox ? `Gasto movido para ${rotuloPeriodo(prox)}` : `Gasto movido para ${dataCurta(data)}`);
    executar(() => backend().salvarGasto(casa(), g.id, { data }));
  }

  function lista_(p) {
    const doPeriodo = gastosDoPeriodo(p, gastos)
      .sort((a, b) => (a.data === b.data ? 0 : a.data < b.data ? 1 : -1));
    if (!doPeriodo.length) {
      return estadoVazio({
        ilustracao: "teto",
        titulo: `Nenhum gasto ${cicloDeFatura() ? "nesta fatura" : "neste período"}`,
        texto: "Use o botão acima para lançar gastos imprevistos, como farmácia, lanche e conserto. Eles saem do limite de imprevistos."
      });
    }
    return h("article", { class: "cartao ct-secao" },
      h("header", { class: "ct-topo" }, h("h3", {}, `Gastos ${cicloDeFatura() ? "da fatura" : "do período"}`), h("span", { class: "ct-subtotal" }, reais(totalGastosDoPeriodo(p, gastos)))),
      h("ul", { class: "ct-lista" }, doPeriodo.map((g) => h("li", {},
        h("button", { class: "ct-linha", type: "button", onclick: () => abrirGasto(g) },
          h("span", { class: "ct-ico", html: icone("teto", 20) }),
          h("span", { class: "ct-info" },
            h("span", { class: "ct-nome" }, g.descricao || "Gasto"),
            h("span", { class: "ct-sub" }, `${DIAS_SEMANA[diaDaSemana(g.data)]}, ${dataCurta(g.data)}` + (g.excessoDe ? ` · levado ${cicloDeFatura() ? "da fatura" : "do período"} anterior` : ""))),
          h("span", { class: "ct-valor" }, reais(g.valorCentavos)),
          h("span", { class: "ct-seta", html: icone("dir", 16) }))))));
  }

  // ----- Datas de uma fatura (quando o cartão fecha noutro dia, como 26 em vez de 29) -----
  // O último dia é o fechamento desta fatura; o primeiro dia é o dia seguinte ao fechamento da anterior.
  // Cada fechamento só pode cair no mês da sua fatura, para uma fatura nunca engolir a outra.
  function erroFatura(msg) { const el = $("erro-fatura"); el.textContent = msg || ""; el.hidden = !msg; }
  function fecharFatura() { $("folha-fatura").hidden = true; faturaAlvo = null; }
  const idAnterior = (f) => somarMeses(f.id, -1);
  const nomeMes = (ym) => new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1, 1).toLocaleDateString("pt-BR", { month: "long" });

  function abrirDatasFatura(f) {
    faturaAlvo = f;
    erroFatura("");
    $("fat-inicio").value = f.inicio;
    $("fat-fim").value = f.fim;
    $("fat-dica").textContent = `Normalmente a fatura fecha no dia ${fatura.fechamento}. Mude só quando o cartão fechar noutro dia: o primeiro dia também muda o fim da fatura anterior.`;
    $("btn-fat-padrao").hidden = !f.datasAjustadas;
    $("btn-fat-padrao").textContent = `Voltar ao dia ${fatura.fechamento}`;
    $("folha-fatura").hidden = false;
  }

  function salvarDatasFatura() {
    const f = faturaAlvo;
    if (!f) return;
    const inicio = $("fat-inicio").value;
    const fim = $("fat-fim").value;
    const iso = /^\d{4}-\d{2}-\d{2}$/;
    if (!iso.test(inicio) || !iso.test(fim)) return erroFatura("Escolha o primeiro e o último dia.");
    if (inicio > fim) return erroFatura("O primeiro dia precisa vir antes do último.");
    if (fim.slice(0, 7) !== f.id) return erroFatura(`O último dia precisa ficar em ${nomeMes(f.id)}, o mês do fechamento desta fatura.`);
    const fechaAnterior = somarDias(inicio, -1);
    if (fechaAnterior.slice(0, 7) !== idAnterior(f)) return erroFatura(`O primeiro dia precisa ser logo depois de um dia de ${nomeMes(idAnterior(f))}, quando fecha a fatura anterior.`);
    fecharFatura();
    contexto.aviso("Datas da fatura atualizadas");
    executar(() => Promise.all([
      fim !== f.fim ? backend().salvarFatura(casa(), f.id, { fechamento: fim }) : null,
      inicio !== f.inicio ? backend().salvarFatura(casa(), idAnterior(f), { fechamento: fechaAnterior }) : null
    ]));
  }

  function voltarDatasPadrao() {
    const f = faturaAlvo;
    if (!f) return;
    fecharFatura();
    contexto.aviso(`A fatura volta a fechar no dia ${fatura.fechamento}`);
    executar(() => Promise.all([
      backend().salvarFatura(casa(), f.id, { fechamento: null }),
      backend().salvarFatura(casa(), idAnterior(f), { fechamento: null })
    ]));
  }

  // ----- Folha de lançamento -----
  function erro(msg) { const el = $("erro-gasto"); el.textContent = msg || ""; el.hidden = !msg; }
  function fechar() { $("folha-gasto").hidden = true; alvo = null; }

  function abrirGasto(g) {
    alvo = g;
    erro("");
    $("gasto-titulo").textContent = g ? "Editar gasto" : "Novo gasto";
    $("gt-valor").value = g ? paraCampo(g.valorCentavos) : "";
    $("gt-desc").value = g ? g.descricao || "" : "";
    const p = selecionado(ciclos());
    $("gt-data").value = g ? g.data : (p && periodoContem(p, hojeIso()) ? hojeIso() : p ? p.inicio : hojeIso());
    const botao = $("btn-excluir-gasto");
    botao.hidden = !g;
    $("btn-gasto-proximo").hidden = !g;
    $("gt-prox-titulo").textContent = cicloDeFatura() ? "Mover para a próxima fatura" : "Mover para o próximo período";
    if (g) { const { data, prox } = destinoDoGasto(g); $("gt-prox-txt").textContent = prox ? `Vai para ${dataCurta(data)}, ${cicloDeFatura() ? "na fatura" : "no período"} de ${rotuloPeriodo(prox)}` : `Vai para ${dataCurta(data)}`; }
    $("folha-gasto").hidden = false;
    requestAnimationFrame(() => $("gt-valor").focus());
  }

  function salvar() {
    const valorCentavos = parseReais($("gt-valor").value);
    const data = $("gt-data").value;
    const descricao = $("gt-desc").value.trim();
    if (!(valorCentavos > 0)) return erro("Informe o valor, por exemplo 25,90.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return erro("Escolha a data do gasto.");
    const per = selecionado(ciclos());
    if (per && !periodoContem(per, data) && !alvo) return erro(`A data precisa ficar dentro ${cicloDeFatura() ? "da fatura" : "do período"} (${rotuloPeriodo(per)}).`);
    const id = alvo ? alvo.id : null;
    fechar();
    contexto.aviso(id ? "Gasto atualizado" : "Gasto lançado");
    executar(() => backend().salvarGasto(casa(), id, { valorCentavos, descricao, data }));
  }

  function excluir() {
    if (!alvo) return;
    const id = alvo.id;
    fechar();
    contexto.aviso("Gasto excluído");
    executar(() => backend().excluirGasto(casa(), id));
  }

  $("folha-gasto").addEventListener("click", (e) => { if (e.target.closest("[data-fechar]")) fechar(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("folha-gasto").hidden) fechar(); });
  $("form-gasto").addEventListener("submit", (e) => { e.preventDefault(); salvar(); });
  $("btn-excluir-gasto").addEventListener("click", excluir);
  $("btn-gasto-proximo").addEventListener("click", moverParaProximoPeriodo);
  $("folha-fatura").addEventListener("click", (e) => { if (e.target.closest("[data-fechar]")) fecharFatura(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("folha-fatura").hidden) fecharFatura(); });
  $("form-fatura").addEventListener("submit", (e) => { e.preventDefault(); salvarDatasFatura(); });
  $("btn-fat-padrao").addEventListener("click", voltarDatasPadrao);

  renderizar();

  return {
    receberMeses(m) { meses = m; pronto.meses = true; renderizar(); },
    receberGastos(l) { gastos = l; pronto.gastos = true; renderizar(); },
    atualizar() { renderizar(); },
    receberFatura() { renderizar(); },
    mostrarFatura(id) { selFatura.id = id; renderizar(); },
    abrirNovo() { abrirGasto(null); },
    limpar() { meses = {}; gastos = []; pronto.meses = pronto.gastos = false; selecao.id = null; selFatura.id = null; fechar(); fecharFatura(); renderizar(); }
  };
}
