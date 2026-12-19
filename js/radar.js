// Radar do Assistente: transforma as contas, os imprevistos, as dívidas e as metas em avisos curtos, já ordenados por importância.
// Tudo é calculado aqui, no aparelho, só com o que a casa cadastrou. Nada sai do app e nada é alterado sozinho.
//
// Cada aviso segue o mesmo desenho:
//   { id, tom, prio, titulo, detalhe, porque, itens?, acao?, evidencia? }
//   tom: "alerta" (agir agora) · "atencao" (vale olhar logo) · "info" (bom saber) · "ok" (boa notícia)
//   titulo: a resposta primeiro ("Luz vence amanhã"); detalhe: uma frase com o contexto
//   porque: de onde veio o aviso, com os números reais (factual, sem julgamento)
//   itens: linhas com botão (ex.: cada conta que vence, com "Paga")
//   acao: o próximo passo em um toque (levar a uma tela ou abrir um formulário)
//   evidencia: função que devolve blocos visuais (gráfico, simulador) para quem quiser ver os números
// O id muda quando o assunto muda (ex.: entra outra conta atrasada), para um aviso dispensado voltar só quando houver novidade.
//
// Para não irritar com avisos fracos, cada regra só dispara com base suficiente (poucos dias de gasto, poucos períodos de histórico etc.).

import { reais, mesCurto, somarMeses, diffMeses } from "./util.js";
import { listaPeriodos, periodoDeHoje, calcularPeriodo, contasDoPeriodo, resumoTetoPeriodo, hojeIso, diasEntre, dataCurta, rotuloPeriodo, temVencimento } from "./periodos.js";
import { dividasAtivas, simularQuitacao, analisarImprevistos, analisarQuitar, analisarOndeVai, quando } from "./analise.js";
import { situacao, ritmoMensal, progressoMeta } from "./invest-calc.js";

const ORDEM_TOM = { alerta: 0, atencao: 1, info: 2, ok: 3 };
export const GRUPO = (a) => (a.tom === "alerta" || a.tom === "atencao" ? "atencao" : "saber");

const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const mesesTxt = (n) => plural(n, "mês", "meses");
const soma = (l, f) => l.reduce((s, x) => s + f(x), 0);

const venceTxt = (iso, hoje) => {
  const d = diasEntre(hoje, iso);
  return d < 0 ? `venceu ${quando(iso, hoje)}` : `vence ${quando(iso, hoje)}`;
};

const blocos = (fn) => () => { try { return fn().blocos; } catch (e) { console.error(e); return null; } };
const irPara = (rotulo, alvo) => ({ rotulo, tipo: "ir", alvo });

// ---------- Regras ----------
// Cada regra recebe um contexto já calculado e devolve zero ou mais avisos.

function regrasPeriodo(c) {
  const { lista, per, hoje } = c;
  if (!per) {
    return [{
      id: "sem-periodo", tom: "alerta", prio: 95,
      titulo: "Hoje não cai em nenhum período",
      detalhe: "Sem o período atual não dá para acompanhar o que vence nem os imprevistos.",
      porque: lista.length ? `O último período cadastrado termina em ${dataCurta(lista[lista.length - 1].fim)}.` : "Ainda não há nenhum período cadastrado.",
      acao: { rotulo: "Criar período", tipo: "periodo" }
    }];
  }
  const dias = diasEntre(hoje, per.fim);
  const temProximo = lista.some((p) => p.inicio > per.fim);
  if (dias <= 3 && !temProximo) {
    return [{
      id: `periodo-termina:${per.id}`, tom: "atencao", prio: 75,
      titulo: dias <= 0 ? "O período termina hoje" : dias === 1 ? "O período termina amanhã" : `O período termina em ${dias} dias`,
      detalhe: "Crie o próximo para continuar acompanhando as contas e os imprevistos.",
      porque: `O período atual vai de ${rotuloPeriodo(per)} e ainda não existe um período depois dele.`,
      acao: { rotulo: "Criar próximo período", tipo: "periodo" }
    }];
  }
  return [];
}

function regrasContas(c) {
  const { per, r, hoje } = c;
  if (!per || !r) return [];
  const abertas = r.itens.filter((i) => !i.paga);
  const linha = (i) => ({
    texto: i.conta.nome,
    sub: `${temVencimento(i.conta) ? `${venceTxt(i.data, hoje)} · ` : ""}${reais(i.valor)}${i.estimada ? " · valor estimado" : ""}`,
    acao: { rotulo: "Marcar paga", tipo: "pagar", periodoId: per.id, contaId: i.conta.id, nome: i.conta.nome }
  });
  const saida = [];

  const atrasadas = abertas.filter((i) => temVencimento(i.conta) && i.data < hoje);
  if (atrasadas.length) {
    const n = atrasadas.length;
    saida.push({
      id: `atrasadas:${atrasadas.map((i) => i.conta.id).sort().join(",")}`, tom: "alerta", prio: 100,
      titulo: n === 1 ? `${atrasadas[0].conta.nome} ${venceTxt(atrasadas[0].data, hoje)}` : `${n} contas passaram do vencimento`,
      detalhe: `Ainda sem marcar como paga${n === 1 ? "" : "s"}: ${reais(soma(atrasadas, (i) => i.valor))}. Se já pagou, é só marcar.`,
      porque: `O vencimento de ${n === 1 ? "a conta" : "cada conta"} é antes de hoje (${dataCurta(hoje)}) e ${n === 1 ? "ela não está marcada" : "elas não estão marcadas"} como paga${n === 1 ? "" : "s"} em Contas.`,
      itens: atrasadas.map(linha), acao: irPara("Abrir Contas", "contas")
    });
  }

  const proximas = abertas.filter((i) => temVencimento(i.conta) && i.data >= hoje && diasEntre(hoje, i.data) <= 3);
  if (proximas.length) {
    const n = proximas.length;
    const estimadas = proximas.filter((i) => i.estimada);
    saida.push({
      id: `proximas:${proximas.map((i) => i.conta.id).sort().join(",")}`, tom: "atencao", prio: 80,
      titulo: n === 1 ? `${proximas[0].conta.nome} ${venceTxt(proximas[0].data, hoje)}` : `${n} contas vencem em até 3 dias`,
      detalhe: `${reais(soma(proximas, (i) => i.valor))} no total.${estimadas.length ? ` ${estimadas.length === 1 ? estimadas[0].conta.nome : "Algumas"} ainda ${estimadas.length === 1 ? "está" : "estão"} com valor estimado: vale conferir antes de pagar.` : ""}`,
      porque: `São as contas em aberto com vencimento entre hoje (${dataCurta(hoje)}) e ${dataCurta(proximas[proximas.length - 1].data)}.`,
      itens: proximas.map(linha), acao: irPara("Abrir Contas", "contas")
    });
  }

  if (r.itens.length && !abertas.length) {
    saida.push({
      id: `contas-pagas:${per.id}`, tom: "ok", prio: 20,
      titulo: "Todas as contas do período estão pagas",
      detalhe: `${plural(r.itens.length, "conta marcada", "contas marcadas")} como paga${r.itens.length === 1 ? "" : "s"}.`,
      porque: `${reais(soma(r.itens, (i) => i.valor))} em ${rotuloPeriodo(per)}.`,
      acao: irPara("Ver Contas", "contas")
    });
  }
  return saida;
}

function regrasTeto(c) {
  const { per, lista, dados, hoje } = c;
  if (!per) return [];
  const t = resumoTetoPeriodo(per, lista, dados.gastos, hoje);
  if (!(t.teto > 0)) return [];
  const ciclo = t.p; // o período ou, com a fatura ligada, a fatura de hoje
  const decorridos = diasEntre(ciclo.inicio, hoje) + 1;
  const total = diasEntre(ciclo.inicio, ciclo.fim) + 1;
  const diasRest = Math.max(0, diasEntre(hoje, ciclo.fim));
  const ritmo = t.gasto / decorridos;
  const projecao = Math.round(ritmo * total);
  const acao = irPara("Ver gastos", "teto");
  // Os números do aviso (caixas) e, embaixo, o gasto dos últimos períodos para comparar.
  const historico = () => { try { return analisarImprevistos(dados, hoje).blocos.filter((b) => b.t === "colunas"); } catch (e) { console.error(e); return []; } };
  const ver = (itens) => () => [{ t: "kpis", itens }, ...historico()];
  const kp = (rotulo, valor, nota, tom = "neutro") => ({ rotulo, valor, nota, tom });

  if (t.estourou) {
    return [{
      id: `teto-estourou:${per.id}`, tom: "alerta", prio: 90,
      titulo: `Imprevistos passou do limite em ${reais(-t.restante)}`,
      detalhe: `${reais(t.gasto)} gastos de ${reais(t.teto)}. ${diasRest === 0 ? "O período acaba hoje." : `Faltam ${plural(diasRest, "dia", "dias")} para o período acabar.`}`,
      porque: `Soma dos ${plural(t.qtdGastos, "gasto lançado", "gastos lançados")} em ${rotuloPeriodo(per)} contra o limite de ${reais(t.teto)}.`,
      acao, evidencia: ver([kp("Gasto", reais(t.gasto), `de ${reais(t.teto)}`, "alerta"), kp("Acima do limite", reais(-t.restante), `${plural(diasRest, "dia", "dias")} para acabar`, "alerta")])
    }];
  }
  const base = decorridos >= 5 && t.qtdGastos >= 2;
  const porDia = t.porDia !== null ? ` Para fechar no limite, dá ${reais(t.porDia)} por dia.` : "";
  if (base && projecao > t.teto * 1.05) {
    return [{
      id: `teto-ritmo:${per.id}`, tom: "atencao", prio: 70,
      titulo: "No ritmo atual, os imprevistos passam do limite",
      detalhe: `A projeção para o fim do período é ${reais(projecao)}, para um limite de ${reais(t.teto)}.${porDia}`,
      porque: `${reais(t.gasto)} em ${plural(decorridos, "dia", "dias")} dá ${reais(Math.round(ritmo))} por dia. Multiplicado pelos ${total} dias do período, chega a ${reais(projecao)}.`,
      acao, evidencia: ver([kp("Gasto até hoje", reais(t.gasto), plural(decorridos, "dia", "dias")), kp("Projeção", reais(projecao), "no fim do período", "alerta"), kp("Limite", reais(t.teto), t.porDia !== null ? `${reais(t.porDia)} por dia` : "")])
    }];
  }
  if (t.pct >= 85 && t.restante > 0) {
    return [{
      id: `teto-quase:${per.id}`, tom: "atencao", prio: 66,
      titulo: `Restam só ${reais(t.restante)} de imprevistos`,
      detalhe: `${t.pct}% do limite já foi usado.${porDia}`,
      porque: `${reais(t.gasto)} gastos de ${reais(t.teto)} até ${dataCurta(hoje)}.`,
      acao, evidencia: ver([kp("Gasto", reais(t.gasto), `${t.pct}% do limite`), kp("Resta", reais(t.restante), t.porDia !== null ? `${reais(t.porDia)} por dia` : "", "alerta")])
    }];
  }
  if (base && projecao <= t.teto * 0.9 && t.restante > 0) {
    return [{
      id: `teto-ok:${per.id}`, tom: "ok", prio: 15,
      titulo: "Imprevistos sob controle",
      detalhe: `Você ainda tem ${reais(t.restante)}${t.porDia !== null ? `, ou ${reais(t.porDia)} por dia até ${dataCurta(ciclo.fim)}` : ""}.`,
      porque: `Ritmo de ${reais(Math.round(ritmo))} por dia; mantido, o período fecha em ${reais(projecao)} de um limite de ${reais(t.teto)}.`,
      acao, evidencia: ver([kp("Gasto até hoje", reais(t.gasto), plural(decorridos, "dia", "dias")), kp("Projeção", reais(projecao), "no fim do período", "ok"), kp("Limite", reais(t.teto), `resta ${reais(t.restante)}`)])
    }];
  }
  return [];
}

function regrasVariaveis(c) {
  const { per, lista, r, dados } = c;
  if (!per || !r) return [];
  const idx = lista.findIndex((p) => p.id === per.id);
  const anteriores = lista.slice(Math.max(0, idx - 3), idx);
  if (anteriores.length < 2) return [];
  const subiram = [];
  for (const it of r.itens) {
    if (it.conta.tipo !== "variavel" || it.estimada) continue;
    const hist = anteriores
      .map((p) => contasDoPeriodo(p, dados.contas).find((x) => x.conta.id === it.conta.id && !x.estimada))
      .filter(Boolean).map((x) => x.valor);
    if (hist.length < 2) continue;
    const media = Math.round(soma(hist, (v) => v) / hist.length);
    const dif = it.valor - media;
    if (media > 0 && dif >= 2000 && dif / media >= 0.15) subiram.push({ it, media, dif, pct: Math.round((dif / media) * 100), n: hist.length });
  }
  if (!subiram.length) return [];
  subiram.sort((a, b) => b.dif - a.dif);
  const topo = subiram[0];
  const n = subiram.length;
  return [{
    id: `variaveis:${subiram.map((s) => s.it.conta.id).sort().join(",")}`, tom: topo.pct >= 30 ? "atencao" : "info", prio: 50,
    titulo: n === 1 ? `${topo.it.conta.nome} subiu ${topo.pct}%` : `${n} contas variáveis subiram`,
    detalhe: n === 1
      ? `${reais(topo.it.valor)} neste período, contra uma média de ${reais(topo.media)}.`
      : subiram.slice(0, 3).map((s) => `${s.it.conta.nome} +${s.pct}%`).join(" · "),
    porque: `Comparado com a média dos últimos ${plural(topo.n, "período", "períodos")} em que o valor foi informado.`,
    acao: irPara("Ver em Contas", "contas"),
    evidencia: () => [{ t: "ranking", titulo: "Média anterior contra agora", itens: subiram.map((s) => ({
      rotulo: s.it.conta.nome, texto: `${reais(s.media)} → ${reais(s.it.valor)}`, pct: Math.min(100, Math.round((s.dif / topo.dif) * 100)), tom: "alerta" })) }]
  }];
}

function regrasDividas(c) {
  const { dados, hoje, r, per } = c;
  const ativas = dividasAtivas(dados);
  if (!ativas.length) return [];
  const saida = [];
  const mesHoje = hoje.slice(0, 7);

  const ultimas = ativas.filter((d) => d.restantes <= 1);
  if (ultimas.length) {
    const libera = soma(ultimas, (d) => d.parcela);
    saida.push({
      id: `ultima-parcela:${ultimas.map((d) => d.id).sort().join(",")}`, tom: "ok", prio: 45,
      titulo: ultimas.length === 1 ? `${ultimas[0].nome} está na última parcela` : `${ultimas.length} dívidas estão na última parcela`,
      detalhe: `Quando ${ultimas.length === 1 ? "ela acabar" : "elas acabarem"}, libera ${reais(libera)} por mês.`,
      porque: ultimas.map((d) => `${d.nome}: ${d.pagas} de ${d.total} pagas, última em ${mesCurto(d.fim)}`).join(" · ") + ".",
      acao: irPara("Ver dívidas", "dividas")
    });
  } else {
    const prox = [...ativas].sort((a, b) => diffMeses(b.fim, a.fim))[0];
    if (prox && diffMeses(mesHoje, prox.fim) <= 3) {
      saida.push({
        id: `fim-proximo:${prox.id}`, tom: "info", prio: 33,
        titulo: `${prox.nome} termina em ${mesCurto(prox.fim)}`,
        detalhe: `Faltam ${plural(prox.restantes, "parcela", "parcelas")}. Depois dela, libera ${reais(prox.parcela)} por mês.`,
        porque: `${prox.pagas} de ${prox.total} parcelas pagas; falta ${reais(prox.restanteCentavos)}.`,
        acao: irPara("Ver dívidas", "dividas")
      });
    }
  }

  // Mesmo ponto de partida do simulador que abre embaixo: o calendário atual (cada parcela até o fim).
  const calendario = simularQuitacao(ativas, 0).base;
  const com = simularQuitacao(ativas, 10000).meses;
  if (calendario >= 3 && calendario - com >= 2) {
    saida.push({
      id: "quitar-extra", tom: "info", prio: 35,
      titulo: `Dá para ficar livre das dívidas ${mesesTxt(calendario - com)} antes`,
      detalhe: `Usando o valor de cada parcela que termina na próxima dívida e somando R$ 100 por mês, o fim passa de ${mesCurto(somarMeses(mesHoje, calendario - 1))} para ${mesCurto(somarMeses(mesHoje, com - 1))}.`,
      porque: "Simulação: você continua pagando por mês o mesmo total de hoje; quando uma parcela termina, o valor dela vai para a dívida de menor saldo. Sem juros cadastrados, o total pago não muda: o ganho é o tempo.",
      acao: irPara("Ver dívidas", "dividas"), evidencia: blocos(() => analisarQuitar(dados))
    });
  }

  if (r && per) {
    const contas = r.fixas + r.variaveis + r.parceladas;
    const peso = contas > 0 ? r.parceladas / contas : 0;
    if (peso >= 0.4) {
      saida.push({
        id: `peso-parcelas:${per.id}`, tom: "info", prio: 30,
        titulo: `As parcelas pesam ${Math.round(peso * 100)}% das contas`,
        detalhe: `${reais(r.parceladas)} de ${reais(contas)} neste período. Cada parcela que termina alivia o mês seguinte.`,
        porque: `Soma das parcelas que vencem em ${rotuloPeriodo(per)} dividida pelas contas do período, sem contar imprevistos.`,
        acao: irPara("Ver dívidas", "dividas"), evidencia: blocos(() => analisarOndeVai(dados, hoje))
      });
    }
  }
  return saida;
}

function regrasComparacao(c) {
  const { per, lista, r, dados } = c;
  if (!per || !r) return [];
  const idx = lista.findIndex((p) => p.id === per.id);
  if (idx < 1) return [];
  const rp = calcularPeriodo(lista[idx - 1], { contas: dados.contas, periodos: lista, gastos: dados.gastos });
  const atual = r.fixas + r.variaveis + r.parceladas;
  const antes = rp.fixas + rp.variaveis + rp.parceladas;
  const dif = atual - antes;
  if (!(antes > 0) || Math.abs(dif) < 5000 || Math.abs(dif) / antes < 0.05) return [];
  const partes = [["Contas fixas", r.fixas - rp.fixas], ["Contas variáveis", r.variaveis - rp.variaveis], ["Parcelas", r.parceladas - rp.parceladas]]
    .filter(([, d]) => d !== 0).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  const sinal = (d) => `${d > 0 ? "+" : "−"}${reais(Math.abs(d))}`;
  return [{
    id: `comparacao:${per.id}`, tom: "info", prio: 32,
    titulo: dif > 0 ? `As contas estão ${reais(dif)} mais altas que no período anterior` : `As contas estão ${reais(-dif)} mais baixas que no período anterior`,
    detalhe: partes.length ? `O que mais mexeu: ${partes[0][0].toLowerCase()} (${sinal(partes[0][1])}).` : "",
    porque: `${reais(atual)} em ${rotuloPeriodo(per)} contra ${reais(antes)} em ${rotuloPeriodo(lista[idx - 1])}, sem contar imprevistos.`,
    acao: irPara("Ver em Contas", "contas"),
    evidencia: () => [{ t: "ranking", titulo: "O que mudou", itens: partes.map(([nome, d]) => ({
      rotulo: nome, texto: sinal(d), pct: Math.min(100, Math.round((Math.abs(d) / Math.abs(partes[0][1])) * 100)), tom: d > 0 ? "alerta" : "ok" })) }]
  }];
}

function regrasMetas(c) {
  const { dados, hoje } = c;
  const inv = dados.invest || {};
  const movs = inv.movs || [], metas = inv.metas || [];
  if (!movs.length) return [];
  const mesHoje = hoje.slice(0, 7);
  const sit = situacao(movs);
  const ritmo = ritmoMensal(movs, mesHoje);
  const acao = irPara("Ver metas", "investimentos");
  const saida = [];
  const noRitmo = [];

  for (const m of metas) {
    if (sit.total >= m.alvoCentavos) continue;
    const pm = progressoMeta(m, sit.total, { ritmo, hoje: mesHoje });
    if (pm.situacao === "atrasada") {
      saida.push({
        id: `meta-atrasada:${m.id}`, tom: "atencao", prio: 65,
        titulo: `O prazo da meta ${m.nome} passou`,
        detalhe: `Faltam ${reais(pm.falta)} (${pm.pct}% alcançado). ${pm.previsto ? `No ritmo atual, chega em ${mesCurto(pm.previsto)}.` : "Defina um novo prazo ou registre aportes."}`,
        porque: `Total investido de ${reais(sit.total)} para um alvo de ${reais(m.alvoCentavos)}; prazo em ${mesCurto(pm.prazoMes)}.`, acao
      });
    } else if (pm.situacao === "abaixo") {
      saida.push({
        id: `meta-abaixo:${m.id}`, tom: "atencao", prio: 60,
        titulo: `A meta ${m.nome} deve atrasar`,
        detalhe: `No ritmo atual (${reais(ritmo)} por mês), chega em ${mesCurto(pm.previsto)}; o prazo é ${mesCurto(pm.prazoMes)}.${pm.porMes ? ` Para chegar a tempo: ${reais(pm.porMes)} por mês.` : ""}`,
        porque: `Faltam ${reais(pm.falta)}. O ritmo é a média dos aportes dos últimos meses fechados, sem contar rendimento.`, acao
      });
    } else if (pm.situacao === "sem-ritmo" && pm.prazoMes && pm.porMes) {
      saida.push({
        id: `meta-sem-aporte:${m.id}`, tom: "info", prio: 38,
        titulo: `A meta ${m.nome} está sem aportes recentes`,
        detalhe: `Para chegar em ${mesCurto(pm.prazoMes)}, o caminho é guardar ${reais(pm.porMes)} por mês.`,
        porque: `Faltam ${reais(pm.falta)} em ${mesesTxt(pm.mesesRestantes)} e não há aportes nos últimos meses.`, acao
      });
    } else if (pm.situacao === "no-ritmo") noRitmo.push({ m, pm });
  }
  if (noRitmo.length) {
    const un = noRitmo.length === 1;
    saida.push({
      id: `meta-ritmo:${noRitmo.map((x) => x.m.id).sort().join(",")}`, tom: "ok", prio: 18,
      titulo: un ? `A meta ${noRitmo[0].m.nome} está no ritmo` : `${noRitmo.length} metas estão no ritmo`,
      detalhe: un ? `${noRitmo[0].pm.pct}% alcançado; chega em ${mesCurto(noRitmo[0].pm.previsto)}, dentro do prazo (${mesCurto(noRitmo[0].pm.prazoMes)}).` : noRitmo.map((x) => `${x.m.nome} ${x.pm.pct}%`).join(" · "),
      porque: `Mantendo ${reais(ritmo)} por mês de aportes, ${un ? "ela chega" : "todas chegam"} antes do prazo.`, acao
    });
  }

  if (sit.ultimoSaldoData) {
    const dias = diasEntre(sit.ultimoSaldoData, hoje);
    if (dias > 45) {
      saida.push({
        id: "saldo-antigo", tom: "info", prio: 40,
        titulo: `O saldo investido foi informado há ${dias} dias`,
        detalhe: "Atualize para as metas e o rendimento refletirem o valor de hoje.",
        porque: `O último saldo informado é de ${dataCurta(sit.ultimoSaldoData)}; aportes e retiradas depois dele entram na conta, mas o rendimento não.`,
        acao: irPara("Atualizar saldo", "investimentos")
      });
    }
  }
  return saida;
}

const REGRAS = [regrasPeriodo, regrasContas, regrasTeto, regrasVariaveis, regrasDividas, regrasComparacao, regrasMetas];

// dados: { contas, meses, gastos, invest: { movs, metas } }
export function gerarRadar(dados, hoje = hojeIso()) {
  if (!(dados.contas || []).length) return { vazio: true, insights: [], linha: "", periodo: null };
  const lista = listaPeriodos(dados.meses);
  const per = periodoDeHoje(lista, hoje);
  const r = per ? calcularPeriodo(per, { contas: dados.contas, periodos: lista, gastos: dados.gastos }) : null;
  const ctx = { dados, hoje, lista, per, r };
  const insights = [];
  for (const regra of REGRAS) {
    try { insights.push(...regra(ctx)); } catch (e) { console.error(e); }
  }
  insights.sort((a, b) => ORDEM_TOM[a.tom] - ORDEM_TOM[b.tom] || b.prio - a.prio);

  // Uma linha de contexto para o topo da tela (independe dos avisos dispensados).
  let linha = "";
  if (r) {
    const abertas = r.itens.filter((i) => !i.paga);
    const t = resumoTetoPeriodo(per, lista, dados.gastos, hoje);
    const partes = [abertas.length ? `${plural(abertas.length, "conta em aberto", "contas em aberto")} (${reais(soma(abertas, (i) => i.valor))})` : "contas todas pagas"];
    if (t.teto > 0) partes.push(t.estourou ? "imprevistos acima do limite" : t.porDia !== null ? `${reais(t.porDia)} por dia de imprevistos` : "limite de imprevistos usado");
    linha = partes.join(" · ");
  }
  return { vazio: false, insights, linha, periodo: per ? rotuloPeriodo(per) : null };
}
