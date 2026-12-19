// Motor do Assistente: responde perguntas sobre as finanças usando só os dados do app, no próprio aparelho.
// Nada sai daqui: são cálculos, não uma IA externa. Cada análise devolve { titulo, blocos, sugestoes }.
//
// Blocos visuais (a tela os desenha em assistente.js):
//   kpis (números em destaque) · colunas (gráfico de colunas tocável) · anel (progresso) · pilha (divisão em partes)
//   ranking (barras horizontais) · tempo (linha do tempo) · simulador (controle deslizante) · dica (aviso colorido)
//   chips (etiquetas) · detalhes (conteúdo que abre ao tocar) · p (texto curto)

import { reais, mesCurto, somarMeses, diffMeses, mesAtual } from "./util.js";
import { listaPeriodos, periodoDeHoje, calcularPeriodo, derivarDividas, hojeIso, resumoTetoPeriodo, rotuloPeriodo, temVencimento, diasEntre, dataCurta } from "./periodos.js";
import { diaDaSemana, DIAS_SEMANA } from "./calendario.js";
import { calcularDivida, calcularResumo, rotuloDivida } from "./dividas.js";

// "hoje", "amanhã", "ontem", "há 3 dias", "dia 02/12 (terça)"
export function quando(iso, hoje) {
  const d = diasEntre(hoje, iso);
  if (d === 0) return "hoje";
  if (d === 1) return "amanhã";
  if (d === -1) return "ontem";
  if (d < 0) return `há ${-d} dias`;
  return `dia ${dataCurta(iso)} (${DIAS_SEMANA[diaDaSemana(iso)]})`;
}

const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const p = (txt) => ({ t: "p", txt });
const sinal = (c) => (c > 0 ? "+" : c < 0 ? "−" : "");
const difTxt = (c) => `${sinal(c)}${reais(Math.abs(c))}`;

// ---------- Cálculos puros ----------

// Totais de cada período já existente (o que foi gasto de verdade: imprevistos pelo gasto real).
export function historicoPeriodos(dados, tamanho = 6, hoje = hojeIso()) {
  const lista = listaPeriodos(dados.meses);
  const atual = periodoDeHoje(lista, hoje);
  const ateAgora = lista.filter((x) => x.inicio <= (atual ? atual.inicio : hoje));
  return ateAgora.slice(-tamanho).map((per) => {
    const r = calcularPeriodo(per, { contas: dados.contas, periodos: lista, gastos: dados.gastos });
    return { ...r, rotulo: rotuloPeriodo(per), atual: !!atual && per.id === atual.id };
  });
}

// Parcelas ainda por pagar: [{ nome, parcela, restantes, restanteCentavos, fim }]
export function dividasAtivas(dados) {
  const lista = listaPeriodos(dados.meses);
  return derivarDividas(dados.contas, lista)
    .map((d) => {
      const c = calcularDivida(d);
      return { id: d.id, nome: rotuloDivida(d), parcela: d.valorCentavos, restantes: c.restantes, restanteCentavos: c.restanteCentavos, fim: c.fim, conta: d.grupo || d.nome, total: d.totalParcelas, pagas: c.pagasN };
    })
    .filter((d) => d.restantes > 0);
}

// Simula quitar mais rápido: todo mês você paga o mesmo valor total (parcelas de hoje + extra).
// Quando uma dívida acaba, a parcela dela passa a ir para a próxima (bola de neve, menor saldo primeiro).
// Não há juros cadastrados, então o total pago não muda: o ganho é ficar livre das dívidas antes.
export function simularQuitacao(ativas, extraCentavos) {
  const base = ativas.length ? Math.max(...ativas.map((d) => d.restantes)) : 0;
  if (!ativas.length) return { meses: 0, base: 0, ordem: [] };
  const ds = ativas.map((d) => ({ nome: d.nome, parcela: d.parcela, restantes: d.restantes, credito: 0, fimMes: null }));
  const orcamento = ds.reduce((s, d) => s + d.parcela, 0) + Math.max(0, extraCentavos);
  let mes = 0;
  while (ds.some((d) => d.restantes > 0) && mes < 600) {
    mes++;
    let sobra = orcamento;
    for (const d of ds) if (d.restantes > 0) { d.restantes--; sobra -= d.parcela; if (d.restantes === 0) d.fimMes = mes; }
    const fila = ds.filter((d) => d.restantes > 0).sort((a, b) => a.restantes * a.parcela - b.restantes * b.parcela);
    for (const d of fila) {
      if (sobra <= 0) break;
      d.credito += sobra; sobra = 0;
      while (d.credito >= d.parcela && d.restantes > 0) { d.credito -= d.parcela; d.restantes--; if (d.restantes === 0) d.fimMes = mes; }
      sobra = d.restantes === 0 ? d.credito : 0;
      if (d.restantes === 0) d.credito = 0;
    }
  }
  return { meses: mes, base, ordem: ds.filter((d) => d.fimMes).sort((a, b) => a.fimMes - b.fimMes).map((d) => ({ nome: d.nome, fimMes: d.fimMes })) };
}

// Primeiro número em reais dentro do texto: "200", "R$ 150,50", "1.200".
export function extrairValor(txt) {
  const m = String(txt || "").match(/(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?/);
  if (!m) return null;
  const inteiro = Number(m[1].replace(/\./g, ""));
  const cent = m[2] ? Number(m[2].padEnd(2, "0")) : 0;
  return inteiro * 100 + cent;
}

// ---------- Análises ----------
const kpi = (rotulo, valor, nota, tom) => ({ rotulo, valor, nota, tom });
const dica = (tom, txt) => ({ t: "dica", tom, txt });
const mesesTxt = (n) => `${n} ${n === 1 ? "mês" : "meses"}`;

function semDados(dados) {
  return !(dados.contas || []).length;
}

const VAZIO = {
  titulo: "Ainda não tenho o que analisar",
  blocos: [dica("info", "Cadastre suas contas e crie um período em Contas. Quando houver dados, eu calculo tudo por aqui.")],
  sugestoes: []
};

const SUG = {
  vence: "O que vence esta semana?",
  cabe: "Cabe um gasto de R$ 150 agora?",
  mes: "Como estamos mês a mês?",
  quitar: "Como quitar mais rápido?",
  fim: "Quando fico livre das dívidas?",
  resumo: "Como está este período?",
  imprev: "Como estão os imprevistos?",
  gasta: "Onde vai meu dinheiro?"
};

export function analisarMesAMes(dados, hoje) {
  if (semDados(dados)) return VAZIO;
  const hist = historicoPeriodos(dados, 6, hoje);
  if (hist.length < 2) {
    return { titulo: "Mês a mês", blocos: [dica("info", "Só existe um período cadastrado, então ainda não dá para comparar. Crie o próximo em Contas.")], sugestoes: [SUG.resumo, SUG.quitar] };
  }
  const ultimo = hist[hist.length - 1], penultimo = hist[hist.length - 2];
  const dif = ultimo.totalReal - penultimo.totalReal;
  const pct = penultimo.totalReal ? Math.round((Math.abs(dif) / penultimo.totalReal) * 100) : 0;
  const media = Math.round(hist.reduce((s, x) => s + x.totalReal, 0) / hist.length);
  const partes = [["Contas fixas", "fixas"], ["Contas variáveis", "variaveis"], ["Parcelas", "parceladas"], ["Imprevistos", "gastoTeto"]]
    .map(([nome, k]) => ({ nome, d: ultimo[k] - penultimo[k] })).filter((x) => x.d !== 0).sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
  const blocos = [
    { t: "kpis", itens: [
      kpi("Este período", reais(ultimo.totalReal), ultimo.rotulo, "neutro"),
      kpi(dif <= 0 ? "Caiu" : "Subiu", `${dif <= 0 ? "↓" : "↑"} ${reais(Math.abs(dif))}`, `${pct}% vs período anterior`, dif <= 0 ? "ok" : "alerta"),
      kpi("Média", reais(media), `últimos ${hist.length} períodos`, "neutro")] },
    { t: "colunas", titulo: "Total de cada período (toque numa coluna)", itens: hist.map((x, i) => ({
      rotulo: x.rotulo.split(" a ")[0], valor: x.totalReal, texto: reais(x.totalReal),
      detalhe: x.rotulo, extra: i ? `${difTxt(x.totalReal - hist[i - 1].totalReal)} vs anterior` : "", atual: x.atual })) }
  ];
  if (partes.length) {
    const top = partes[0];
    blocos.push(dica(top.d > 0 ? "alerta" : "ok", `O que mais mexeu: ${top.nome} (${difTxt(top.d)}).`));
    if (partes.length > 1) blocos.push({ t: "detalhes", titulo: "Ver todas as variações", blocos: [{ t: "ranking", itens: partes.map((x) => ({ rotulo: x.nome, texto: difTxt(x.d), pct: Math.min(100, Math.round((Math.abs(x.d) / Math.abs(top.d)) * 100)), tom: x.d > 0 ? "alerta" : "ok" })) }] });
  }
  return { titulo: "Mês a mês", blocos, sugestoes: [SUG.gasta, SUG.imprev, SUG.quitar] };
}

export function analisarQuitar(dados, extra = 0) {
  const ativas = dividasAtivas(dados);
  if (!ativas.length) {
    return { titulo: "Quitar mais rápido", blocos: [dica("info", "Não há parcelas em aberto. Quando você cadastrar uma conta parcelada (cartão, empréstimo), eu sugiro a melhor ordem para quitar.")], sugestoes: [SUG.mes, SUG.resumo] };
  }
  const porSaldo = [...ativas].sort((a, b) => a.restanteCentavos - b.restanteCentavos);
  const primeira = porSaldo[0];
  const blocos = [
    dica("ok", `Comece por ${primeira.nome}: faltam só ${primeira.restantes} ${primeira.restantes === 1 ? "parcela" : "parcelas"}. Ao acabar, libera ${reais(primeira.parcela)} por mês.`),
    { t: "tempo", titulo: "Ordem sugerida (menor saldo primeiro)", itens: porSaldo.map((d, i) => ({
      quando: `${i + 1}º`, titulo: d.nome, nota: `falta ${reais(d.restanteCentavos)} · ${d.restantes}× ${reais(d.parcela)}`,
      pct: d.total ? Math.round((d.pagas / d.total) * 100) : 0, rotuloPct: `${d.pagas} de ${d.total} pagas` })) },
    { t: "simulador", titulo: "E se sobrar um valor a mais por mês?", ativas: ativas.map((d) => ({ nome: d.nome, parcela: d.parcela, restantes: d.restantes })), extra: extra > 0 ? extra : 10000, max: 100000, passo: 5000, hoje: mesAtual() }
  ];
  return { titulo: "Quitar mais rápido", blocos, sugestoes: [SUG.fim, SUG.mes] };
}

export function analisarFim(dados) {
  const ativas = dividasAtivas(dados);
  if (!ativas.length) return { titulo: "Fim das dívidas", blocos: [dica("ok", "Nenhuma parcela em aberto no momento. 🎉")], sugestoes: [SUG.mes, SUG.resumo] };
  const resumo = calcularResumo(derivarDividas(dados.contas, listaPeriodos(dados.meses)));
  const porFim = [...ativas].sort((a, b) => diffMeses(b.fim, a.fim));
  const blocos = [
    { t: "kpis", itens: [
      kpi("Livre em", resumo.fim ? mesCurto(resumo.fim) : "—", `${mesesTxt(Math.max(...ativas.map((d) => d.restantes)))} restantes`, "neutro"),
      kpi("Falta pagar", reais(resumo.restanteCentavos), `${ativas.length} ${ativas.length === 1 ? "dívida" : "dívidas"}`, "alerta"),
      kpi("Já quitado", `${resumo.quitadoPct}%`, "do total parcelado", "ok")] },
    { t: "anel", pct: resumo.quitadoPct, centro: `${resumo.quitadoPct}%`, sub: "quitado" },
    { t: "tempo", titulo: "Quando cada uma termina", itens: porFim.map((d) => ({
      quando: mesCurto(d.fim), titulo: d.nome, nota: `${d.restantes} restantes · libera ${reais(d.parcela)}/mês depois`,
      pct: d.total ? Math.round((d.pagas / d.total) * 100) : 0, rotuloPct: `${d.pagas} de ${d.total} pagas` })) }
  ];
  return { titulo: "Fim das dívidas", blocos, sugestoes: [SUG.quitar, SUG.mes] };
}

export function analisarResumo(dados, hoje) {
  if (semDados(dados)) return VAZIO;
  const lista = listaPeriodos(dados.meses);
  const per = periodoDeHoje(lista, hoje);
  if (!per) return { titulo: "Período atual", blocos: [dica("info", "Hoje não cai em nenhum período. Crie o período atual em Contas.")], sugestoes: [SUG.mes] };
  const r = calcularPeriodo(per, { contas: dados.contas, periodos: lista, gastos: dados.gastos });
  const t = resumoTetoPeriodo(per, lista, dados.gastos, hoje);
  const abertas = r.itens.filter((i) => !i.paga).map((i) => i.conta.nome);
  const cats = [["Fixas", r.fixas], ["Variáveis", r.variaveis], ["Parcelas", r.parceladas], ["Imprevistos", r.gastoTeto]].filter((x) => x[1] > 0);
  const blocos = [
    { t: "anel", pct: r.pagoPct, centro: `${r.qtdPagas}/${r.qtdContas}`, sub: "pagas", titulo: rotuloPeriodo(per) },
    { t: "kpis", itens: [
      kpi("Falta pagar", reais(r.faltaPagar), `${r.qtdContas - r.qtdPagas} ${r.qtdContas - r.qtdPagas === 1 ? "conta" : "contas"}`, r.faltaPagar > 0 ? "alerta" : "ok"),
      kpi("Imprevistos", reais(t.gasto), `de ${reais(t.teto)} · ${t.pct}%`, t.estourou ? "alerta" : "neutro")] },
    { t: "pilha", titulo: "Para onde vai este período", itens: cats.map(([nome, valor]) => ({ nome, valor, texto: reais(valor) })) }
  ];
  if (abertas.length) blocos.push({ t: "chips", titulo: "Ainda sem marcar como paga", itens: abertas.slice(0, 8).map((n) => ({ txt: n, tom: "alerta" })) });
  if (t.estourou) blocos.push(dica("alerta", `Os imprevistos passaram do limite em ${reais(-t.restante)}.`));
  else if (t.porDia !== null) blocos.push(dica("info", `Dá para gastar ${reais(t.porDia)} por dia em imprevistos até o fim do período.`));
  return { titulo: "Período atual", blocos, sugestoes: [SUG.mes, SUG.imprev, SUG.quitar] };
}

export function analisarImprevistos(dados, hoje) {
  const lista = listaPeriodos(dados.meses);
  if (!lista.length) return VAZIO;
  const hist = lista.filter((x) => x.inicio <= hoje).slice(-6).map((per) => resumoTetoPeriodo(per, lista, dados.gastos, hoje));
  const comGasto = hist.filter((x) => x.gasto > 0);
  if (!comGasto.length) return { titulo: "Imprevistos", blocos: [dica("info", "Ainda não há gastos lançados em Imprevistos.")], sugestoes: [SUG.resumo, SUG.mes] };
  const media = Math.round(comGasto.reduce((s, x) => s + x.gasto, 0) / comGasto.length);
  const estouros = hist.filter((x) => x.estourou).length;
  const ult = hist[hist.length - 1];
  const gastos = (dados.gastos || []).filter((g) => g.data >= lista[Math.max(0, lista.length - 6)].inicio);
  const maior = [...gastos].sort((a, b) => b.valorCentavos - a.valorCentavos)[0];
  const blocos = [
    { t: "kpis", itens: [
      kpi("Média", reais(media), "por período", "neutro"),
      kpi("Limite", reais(ult.teto), "atual", "neutro"),
      kpi("Estouros", `${estouros}`, `em ${hist.length} períodos`, estouros ? "alerta" : "ok")] },
    { t: "colunas", titulo: "Gasto em cada período (toque numa coluna)", limite: { valor: ult.teto, rotulo: "limite" },
      itens: hist.map((x) => ({ rotulo: rotuloPeriodo(x.p).split(" a ")[0], valor: x.gasto, texto: reais(x.gasto), detalhe: `${rotuloPeriodo(x.p)} · ${x.teto ? Math.round((x.gasto / x.teto) * 100) : 0}% do limite`, tom: x.estourou ? "alerta" : "ok", atual: periodoContem2(x.p, hoje) })) }
  ];
  blocos.push(dica(estouros ? "alerta" : "ok", estouros ? `O limite foi ultrapassado em ${estouros} dos últimos ${hist.length} períodos.` : `O limite foi respeitado em todos os últimos ${hist.length} períodos.`));
  if (media > ult.teto && ult.teto > 0) blocos.push(dica("info", `A média está acima do limite. Considere subir para ${reais(Math.ceil(media / 5000) * 5000)} ou segurar os gastos.`));
  if (maior) blocos.push({ t: "chips", titulo: "Maior gasto", itens: [{ txt: `${maior.descricao || "Gasto"} · ${reais(maior.valorCentavos)}`, tom: "info" }] });
  return { titulo: "Imprevistos", blocos, sugestoes: [SUG.gasta, SUG.mes] };
}
const periodoContem2 = (p, hoje) => hoje >= p.inicio && hoje <= p.fim;

export function analisarOndeVai(dados, hoje) {
  if (semDados(dados)) return VAZIO;
  const lista = listaPeriodos(dados.meses);
  const per = periodoDeHoje(lista, hoje);
  if (!per) return { titulo: "Onde vai o dinheiro", blocos: [dica("info", "Hoje não cai em nenhum período. Crie o período atual em Contas.")], sugestoes: [SUG.mes] };
  const r = calcularPeriodo(per, { contas: dados.contas, periodos: lista, gastos: dados.gastos });
  const cats = [["Fixas", r.fixas], ["Variáveis", r.variaveis], ["Parcelas", r.parceladas], ["Imprevistos", r.gastoTeto]].filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1]);
  const total = cats.reduce((s, x) => s + x[1], 0) || 1;
  const maiores = [...r.itens].sort((a, b) => b.valor - a.valor).slice(0, 5);
  const topo = maiores[0] ? maiores[0].valor : 1;
  const blocos = [
    { t: "kpis", itens: [kpi("Total do período", reais(total), rotuloPeriodo(per), "neutro")] },
    { t: "pilha", titulo: "Por categoria", itens: cats.map(([nome, valor]) => ({ nome, valor, texto: reais(valor) })) },
    { t: "ranking", titulo: "Maiores contas", itens: maiores.map((i) => ({ rotulo: i.conta.nome, texto: reais(i.valor), pct: Math.round((i.valor / topo) * 100) })) }
  ];
  const par = r.parceladas / total;
  if (par >= 0.3) blocos.push(dica("alerta", `As parcelas pesam ${Math.round(par * 100)}% do período. Quitá-las é o que mais alivia o orçamento.`));
  return { titulo: "Onde vai o dinheiro", blocos, sugestoes: [SUG.quitar, SUG.imprev, SUG.mes] };
}

export function analisarVencimentos(dados, hoje) {
  if (semDados(dados)) return VAZIO;
  const lista = listaPeriodos(dados.meses);
  const per = periodoDeHoje(lista, hoje);
  if (!per) return { titulo: "Próximos vencimentos", blocos: [dica("info", "Hoje não cai em nenhum período. Crie o período atual em Contas.")], sugestoes: [SUG.mes] };
  const r = calcularPeriodo(per, { contas: dados.contas, periodos: lista, gastos: dados.gastos });
  const abertas = r.itens.filter((i) => !i.paga && temVencimento(i.conta));
  const atrasadas = abertas.filter((i) => i.data < hoje);
  const proximas = abertas.filter((i) => i.data >= hoje && diasEntre(hoje, i.data) <= 7);
  const resto = abertas.filter((i) => i.data >= hoje && diasEntre(hoje, i.data) > 7);
  const semDia = r.itens.filter((i) => !i.paga && !temVencimento(i.conta));
  if (!atrasadas.length && !proximas.length) {
    const blocos = [dica("ok", "Nada vence nos próximos 7 dias e não há conta atrasada.")];
    if (resto.length) blocos.push(dica("info", `A próxima é ${resto[0].conta.nome}, ${quando(resto[0].data, hoje)} (${reais(resto[0].valor)}).`));
    if (semDia.length) blocos.push(dica("info", `${semDia.length === 1 ? "Há 1 conta" : `Há ${semDia.length} contas`} em aberto sem dia de vencimento: ${semDia.slice(0, 4).map((i) => i.conta.nome).join(", ")}.`));
    return { titulo: "Próximos vencimentos", blocos, sugestoes: [SUG.resumo, SUG.cabe] };
  }
  const lista7 = [...atrasadas, ...proximas];
  const topo = Math.max(...lista7.map((i) => i.valor), 1);
  const blocos = [
    { t: "kpis", itens: [
      kpi("Vence em 7 dias", reais(proximas.reduce((s, i) => s + i.valor, 0)), `${proximas.length} ${proximas.length === 1 ? "conta" : "contas"}`, "neutro"),
      kpi("Atrasadas", reais(atrasadas.reduce((s, i) => s + i.valor, 0)), `${atrasadas.length} ${atrasadas.length === 1 ? "conta" : "contas"}`, atrasadas.length ? "alerta" : "ok")] },
    { t: "ranking", titulo: "Em ordem de vencimento", itens: lista7.map((i) => ({
      rotulo: `${i.conta.nome} · ${i.data < hoje ? `venceu ${quando(i.data, hoje)}` : quando(i.data, hoje)}`, texto: reais(i.valor), pct: Math.round((i.valor / topo) * 100), tom: i.data < hoje ? "alerta" : undefined })) }
  ];
  if (atrasadas.length) blocos.push(dica("alerta", "Se já pagou, marque a conta como paga em Contas para ela sair daqui."));
  if (proximas.some((i) => i.estimada)) blocos.push(dica("info", "Algumas contas ainda têm valor estimado. Confira antes de pagar."));
  return { titulo: "Próximos vencimentos", blocos, sugestoes: [SUG.cabe, SUG.resumo] };
}

// "Cabe um gasto de R$ 150?": compara com o que sobra do limite de imprevistos. As contas do período já estão separadas.
export function analisarCabe(dados, hoje, valor) {
  const lista = listaPeriodos(dados.meses);
  if (semDados(dados) || !lista.length) return VAZIO;
  const per = periodoDeHoje(lista, hoje);
  if (!per) return { titulo: "Cabe no limite?", blocos: [dica("info", "Hoje não cai em nenhum período. Crie o período atual em Contas.")], sugestoes: [SUG.mes] };
  const t = resumoTetoPeriodo(per, lista, dados.gastos, hoje);
  if (!(t.teto > 0)) return { titulo: "Cabe no limite?", blocos: [dica("info", "Este período está sem limite de imprevistos. Defina um em Imprevistos para eu comparar.")], sugestoes: [SUG.resumo] };
  const fimCiclo = t.p.fim; // fim do período ou, com a fatura ligada, da fatura de hoje
  const diasRest = diasEntre(hoje, fimCiclo) + 1;
  if (!valor) {
    return { titulo: "Quanto dá para gastar", blocos: [
      { t: "kpis", itens: [kpi("Sobra do limite", reais(Math.max(0, t.restante)), `de ${reais(t.teto)}`, t.estourou ? "alerta" : "ok"), kpi("Por dia", t.porDia !== null ? reais(t.porDia) : "—", `até ${dataCurta(fimCiclo)}`, "neutro")] },
      dica("info", "Diga o valor para eu conferir, por exemplo: “Cabe R$ 150?”.")], sugestoes: [SUG.cabe, SUG.imprev] };
  }
  const depois = t.restante - valor;
  const cabe = depois >= 0;
  const porDiaDepois = cabe && diasRest > 0 ? Math.floor(depois / diasRest) : null;
  const blocos = [
    { t: "kpis", itens: [
      kpi("Sobra hoje", reais(Math.max(0, t.restante)), `de ${reais(t.teto)}`, "neutro"),
      kpi(cabe ? "Depois do gasto" : "Faltaria", reais(Math.abs(depois)), cabe ? (porDiaDepois !== null ? `${reais(porDiaDepois)} por dia` : "") : "acima do limite", cabe ? "ok" : "alerta")] },
    dica(cabe ? "ok" : "alerta", cabe
      ? `Cabe. Os ${reais(valor)} saem do limite de imprevistos e ainda sobram ${reais(depois)} até ${dataCurta(fimCiclo)}.`
      : `Não cabe no limite de imprevistos: faltariam ${reais(-depois)}. Dá para fazer, mas o limite do período estoura.`),
    p("Considero só o limite de imprevistos. As contas em aberto do período já estão separadas e não entram aqui.")
  ];
  return { titulo: cabe ? "Cabe no limite" : "Passa do limite", blocos, sugestoes: [SUG.imprev, SUG.vence] };
}

// ---------- Interpretação da pergunta ----------
const REGRAS = [
  { id: "cabe", re: /\bcabe|posso gastar|posso comprar|consigo gastar|da para gastar|da pra gastar|comprar|gastar r/ },
  { id: "quitar", re: /quit|antecip|adiant|pagar mais|a mais|rapido|sobrar|extra|bola de neve|acabar/ },
  { id: "vence", re: /venc|proximas contas|proximos pagamentos|esta semana|essa semana|da semana|atrasad/ },
  { id: "fim", re: /livre|terminar|termina|acaba|quando|fim das|previsao/ },
  { id: "imprev", re: /imprevist|limite|teto/ },
  { id: "onde", re: /onde|gast|categoria|maior|pesa|composicao|divid.*(gasto|conta)/ },
  { id: "mes", re: /mes a mes|evolu|compar|historic|anterior|subiu|caiu|variac|tendenc|metric|desempenho|melhor|piorou/ },
  { id: "resumo", re: /resumo|periodo|situacao|como estamos|como esta|pagas|falta pagar|atual|hoje/ }
];

export function responder(pergunta, dados, hoje = hojeIso()) {
  const q = norm(pergunta);
  const extra = extrairValor(q);
  const acha = REGRAS.find((r) => r.re.test(q));
  let id = acha ? acha.id : null;
  // "pagar R$ 200 a mais": o número com a ideia de pagar mais vira simulação
  if (id !== "cabe" && extra && /mais|extra|sobr|adiant|antecip/.test(q)) id = "quitar";
  switch (id) {
    case "cabe": return analisarCabe(dados, hoje, extra);
    case "vence": return analisarVencimentos(dados, hoje);
    case "quitar": return analisarQuitar(dados, extra && /mais|extra|sobr|adiant|antecip/.test(q) ? extra : 0);
    case "fim": return analisarFim(dados);
    case "imprev": return analisarImprevistos(dados, hoje);
    case "onde": return analisarOndeVai(dados, hoje);
    case "mes": return analisarMesAMes(dados, hoje);
    case "resumo": return analisarResumo(dados, hoje);
    default: return {
      titulo: "Não entendi bem",
      blocos: [dica("info", "Ainda sou um assistente simples e entendo estes assuntos. Toque em um deles ou escreva algo parecido.")],
      sugestoes: [SUG.vence, SUG.cabe, SUG.quitar, SUG.fim, SUG.mes, SUG.gasta]
    };
  }
}

export const SUGESTOES_INICIAIS = [SUG.vence, SUG.cabe, SUG.gasta, SUG.quitar, SUG.fim, SUG.mes];
