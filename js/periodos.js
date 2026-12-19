// Períodos: Contas e Teto de gastos funcionam por período, não por mês do calendário.
//
// Período: { id, inicio: "AAAA-MM-DD", fim: "AAAA-MM-DD", valores: { [idDaConta]: centavos }, pagas: { [idDaConta]: true }, teto: centavos | null }
//   - o período é criado na mão (ex.: 20/10 a 19/11) e fica guardado em households/{casa}/months/{id};
//   - documentos antigos "AAAA-MM" (sem inicio/fim) valem como o mês inteiro do calendário;
//   - valores: valor real de uma conta variável (ou reajuste) só neste período;
//   - pagas: contas que já foram pagas neste período (o checklist da tela Contas);
//   - teto: vale para este período e para os seguintes, até alguém mudar de novo.
//   - com a fatura dos imprevistos ligada (dia de fechamento), os imprevistos têm ciclo próprio: veja "Fatura dos imprevistos".
// Conta: { id, nome, tipo: "fixa" | "variavel" | "parcelada", valorCentavos, inicio: "AAAA-MM", fim: "AAAA-MM" | null, dia: 1..31 | null }
//   - a conta entra no período em que o dia dela cai (sem dia, entra no começo do período);
//   - conta "parcelada" (cartão, empréstimo...) guarda parcelas: [{ id, nome, valorCentavos, total, mesInicio: "AAAA-MM", pagasAntes }].
//     O valor dela no período é a soma das parcelas que vencem naquele mês. Marcar a conta como paga num período
//     paga as parcelas daquele mês. É daí que a aba Dívidas tira o andamento (derivarDividas).
//   - parcela adiantada: it.adiantadas = [{ k, em: "AAAA-MM" }] são as parcelas k escolhidas para pagar antes do vencimento, em "em".
//     Elas saem de Contas nos meses em que venceriam e contam como pagas nas Dívidas; as outras seguem o fluxo normal.

import { h, somarMeses, diffMeses } from "./util.js";
import { icone } from "./icones.js";
import { diasNoMes, diaDaSemana, diasUteisEntre } from "./calendario.js";

export const TETO_PADRAO_CENTAVOS = 50000;

const dois = (n) => String(n).padStart(2, "0");

// ---------- Datas "AAAA-MM-DD" ----------
export const paraIso = (d) => `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}`;
export const hojeIso = () => paraIso(new Date());
const utc = (iso) => { const [a, m, d] = iso.split("-").map(Number); return Date.UTC(a, m - 1, d); };

export function somarDias(iso, n) {
  const t = new Date(utc(iso) + n * 86400000);
  return `${t.getUTCFullYear()}-${dois(t.getUTCMonth() + 1)}-${dois(t.getUTCDate())}`;
}

export const diasEntre = (a, b) => Math.round((utc(b) - utc(a)) / 86400000);

// Mesmo dia no mês seguinte (31/01 + 1 mês = 28/02 ou 29/02).
export function somarMesesData(iso, n) {
  const ym = somarMeses(iso.slice(0, 7), n);
  return `${ym}-${dois(Math.min(Number(iso.slice(8)), diasNoMes(ym)))}`;
}

// Meses "AAAA-MM" que o intervalo toca.
export function mesesEntre(inicio, fim) {
  const lista = [];
  for (let ym = inicio.slice(0, 7); ym <= fim.slice(0, 7); ym = somarMeses(ym, 1)) lista.push(ym);
  return lista;
}

const dm = (iso) => `${iso.slice(8)}/${iso.slice(5, 7)}`;
export const dataCurta = dm;

// "20/10 a 19/11" (com o ano quando não é o ano atual ou quando cruza o ano).
export function rotuloPeriodo(p) {
  const ano = String(new Date().getFullYear());
  const comAno = p.inicio.slice(0, 4) !== ano || p.fim.slice(0, 4) !== ano;
  const f = (iso) => (comAno ? `${dm(iso)}/${iso.slice(2, 4)}` : dm(iso));
  return `${f(p.inicio)} a ${f(p.fim)}`;
}
export const rotuloCurto = (p) => dm(p.inicio);

// ---------- Lista de períodos ----------
export function listaPeriodos(meses) {
  const lista = [];
  for (const [id, d] of Object.entries(meses || {})) {
    if (!d) continue;
    let inicio = d.inicio, fim = d.fim;
    if (!inicio && /^\d{4}-\d{2}$/.test(id)) { inicio = `${id}-01`; fim = `${id}-${dois(diasNoMes(id))}`; }
    if (!inicio || !fim) continue;
    lista.push({ id, inicio, fim, valores: d.valores || {}, pagas: d.pagas || {}, teto: Number.isFinite(d.teto) ? d.teto : null, legado: !d.inicio });
  }
  return lista.sort((a, b) => (a.inicio < b.inicio ? -1 : a.inicio > b.inicio ? 1 : 0));
}

export const periodoContem = (p, data) => data >= p.inicio && data <= p.fim;
export const periodoDeHoje = (lista, hoje = hojeIso()) => lista.find((p) => periodoContem(p, hoje)) || null;

// Período logo depois deste (sugestão para criar o próximo): mesmo tamanho de "um mês".
export function periodoSeguinte(p) {
  const inicio = somarDias(p.fim, 1);
  return { inicio, fim: somarDias(somarMesesData(inicio, 1), -1) };
}

// Escolha atual, compartilhada por Contas e Teto de gastos.
export const selecao = { id: null };
export function resolverSelecionado(lista, hoje = hojeIso()) {
  let p = lista.find((x) => x.id === selecao.id);
  if (!p) {
    p = periodoDeHoje(lista, hoje) || lista.find((x) => x.fim >= hoje) || lista[lista.length - 1] || null;
    selecao.id = p ? p.id : null;
  }
  return p;
}

// ---------- Cálculos (funções puras) ----------
export function tetoDoPeriodo(p, lista) {
  if (p.fatura) return p.teto;
  if (Number.isFinite(p.teto)) return p.teto;
  let achado = null;
  for (const q of lista || []) {
    if (Number.isFinite(q.teto) && q.inicio < p.inicio && (!achado || q.inicio > achado.inicio)) achado = q;
  }
  return achado ? achado.teto : TETO_PADRAO_CENTAVOS;
}

// ---------- Fatura dos imprevistos ----------
// Os imprevistos podem ter ciclo próprio, como a fatura de um cartão: fecham num dia (ex.: 26) e vencem noutro (ex.: 5).
//   - fatura.fechamento e fatura.vencimento vêm das preferências da casa (households/{casa}.fatura);
//   - fatura.ajustes vêm de households/{casa}/faturas/{AAAA-MM}, um documento por fatura (id = mês do fechamento):
//     { fechamento: "AAAA-MM-DD" (só nesta fatura, quando o cartão fecha noutro dia), teto: centavos (desta fatura em diante) }.
// Fatura: { id, inicio, fim, fechamento, vence, teto, fatura: true }. O fechamento é o último dia da fatura: a que fecha em
// 29/12 junta os gastos de 30/11 a 29/12 e vence em 05/01; a seguinte começa em 30/12. Mudar o primeiro dia de uma fatura
// é mudar o fechamento da anterior. Em Contas a fatura entra no período em que vence. Sem dia de fechamento, os imprevistos seguem o período de
// Contas (o jeito antigo) e fatura.vencimento é só o dia em que eles vencem dentro de cada período.
export const fatura = { fechamento: null, vencimento: null, ajustes: {} };
const diaValido = (n) => Number.isInteger(n) && n >= 1 && n <= 31;
export const cicloDeFatura = () => diaValido(fatura.fechamento) && diaValido(fatura.vencimento);
const noDia = (ym, dia) => `${ym}-${dois(Math.min(dia, diasNoMes(ym)))}`;

function fechamentoDe(ym) {
  const aj = fatura.ajustes[ym];
  if (aj && /^\d{4}-\d{2}-\d{2}$/.test(aj.fechamento || "")) return aj.fechamento;
  return noDia(ym, fatura.fechamento);
}

// Primeiro dia de vencimento depois do fechamento (fecha 26/12 e vence dia 5: 05/01; vence dia 30: 30/12).
function vencimentoDe(fechamento) {
  const ym = fechamento.slice(0, 7);
  const mesmo = noDia(ym, fatura.vencimento);
  return mesmo > fechamento ? mesmo : noDia(somarMeses(ym, 1), fatura.vencimento);
}

// Faturas que cobrem hoje, os períodos, os gastos e a data "ate", com uma folga de meses depois.
// O limite de cada uma é o da própria fatura ou o da anterior; sem nenhum, o do período de Contas da época (dados antigos).
export function listaFaturas(periodos = [], gastos = [], hoje = hojeIso(), ate = null) {
  if (!cicloDeFatura()) return [];
  const datas = [hoje, ...(periodos || []).flatMap((p) => [p.inicio, p.fim]), ...(gastos || []).map((g) => g.data).filter(Boolean)];
  if (ate) datas.push(ate);
  const min = datas.reduce((a, b) => (b < a ? b : a));
  const max = datas.reduce((a, b) => (b > a ? b : a));
  const lista = [];
  let anterior = fechamentoDe(somarMeses(min.slice(0, 7), -2));
  for (let ym = somarMeses(min.slice(0, 7), -1); ym <= somarMeses(max.slice(0, 7), 3); ym = somarMeses(ym, 1)) {
    const fech = fechamentoDe(ym);
    if (fech <= anterior) continue; // ajuste fora de ordem: a fatura fica junto da seguinte
    lista.push({ id: ym, inicio: somarDias(anterior, 1), fim: fech, fechamento: fech, vence: vencimentoDe(fech), fatura: true });
    anterior = fech;
  }
  const ajustes = Object.entries(fatura.ajustes || {}).filter(([, a]) => a && Number.isFinite(a.teto)).sort(([a], [b]) => (a < b ? -1 : 1));
  let herdado = null;
  for (const [id, a] of ajustes) if (lista.length && id < lista[0].id) herdado = a.teto;
  for (const f of lista) {
    const proprio = fatura.ajustes[f.id];
    if (proprio && Number.isFinite(proprio.teto)) herdado = proprio.teto;
    f.teto = herdado !== null ? herdado : tetoDoPeriodo({ inicio: somarDias(f.fim, 1) }, periodos);
    const anteriorAj = fatura.ajustes[somarMeses(f.id, -1)];
    f.datasAjustadas = !!((proprio && proprio.fechamento) || (anteriorAj && anteriorAj.fechamento));
  }
  return lista;
}

export const faturaQueContem = (faturas, data) => faturas.find((f) => periodoContem(f, data)) || null;
export const faturasQueVencemEm = (p, faturas) => faturas.filter((f) => periodoContem(p, f.vence));

// Sem ciclo próprio: data em que os imprevistos vencem dentro do período de Contas (null sem dia de vencimento).
function dataDoTeto(p) {
  return diaValido(fatura.vencimento) ? dataDaConta({ dia: fatura.vencimento, tipo: "parcelada" }, p) : null;
}

export const gastosDoPeriodo = (p, gastos) => (gastos || []).filter((g) => g.data && periodoContem(p, g.data));
export const totalGastosDoPeriodo = (p, gastos) => gastosDoPeriodo(p, gastos).reduce((s, g) => s + g.valorCentavos, 0);

// Data em que a conta cai neste período (null se ela não entra nele).
export function dataDaConta(c, p) {
  const dia = Number(c.dia);
  const temDia = dia >= 1 && dia <= 31;
  const parcelada = c.tipo === "parcelada";
  for (const ym of mesesEntre(p.inicio, p.fim)) {
    const data = temDia ? `${ym}-${dois(Math.min(dia, diasNoMes(ym)))}` : p.inicio;
    const dentroDaVigencia = parcelada || (c.inicio <= data.slice(0, 7) && (!c.fim || data.slice(0, 7) <= c.fim));
    if (periodoContem(p, data) && dentroDaVigencia) return data;
    if (!temDia) break;
  }
  return null;
}

// Parcelas adiantadas de uma parcela: Map(k -> mês em que foi adiantada). Só vale k entre a primeira em aberto e a última.
export function adiantadasDe(it) {
  const mapa = new Map();
  for (const a of it.adiantadas || []) {
    const k = Number(a && a.k);
    if (Number.isInteger(k) && k > (it.pagasAntes || 0) && k <= it.total && !mapa.has(k)) mapa.set(k, a.em || null);
  }
  return mapa;
}

// Parcelas de uma conta parcelada que vencem no mês ym: [{ it, k }]. As adiantadas não entram: já foram pagas.
export function parcelasDoMes(c, ym) {
  const lista = [];
  for (const it of c.parcelas || []) {
    const k = diffMeses(it.mesInicio, ym) + 1;
    if (k >= 1 && k <= it.total && !adiantadasDe(it).has(k)) lista.push({ it, k });
  }
  return lista;
}

export function contasDoPeriodo(p, contas) {
  const valores = p.valores || {};
  const pagas = p.pagas || {};
  const itens = [];
  for (const c of contas || []) {
    const data = dataDaConta(c, p);
    if (!data) continue;
    const paga = pagas[c.id] === true;
    if (c.tipo === "parcelada") {
      const parcelas = parcelasDoMes(c, data.slice(0, 7));
      if (!parcelas.length) continue;
      // Se todas as parcelas do mês já estavam pagas quando a conta foi cadastrada, a conta já nasce paga.
      const antiga = parcelas.every((x) => x.k <= (x.it.pagasAntes || 0));
      itens.push({ conta: c, data, parcelas, valor: parcelas.reduce((s, x) => s + x.it.valorCentavos, 0), alterada: false, estimada: false, paga: paga || antiga, automatica: antiga });
      continue;
    }
    const alterada = Number.isFinite(valores[c.id]);
    itens.push({ conta: c, data, valor: alterada ? valores[c.id] : c.valorCentavos, alterada, estimada: c.tipo === "variavel" && !alterada, paga });
  }
  return itens.sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : a.conta.nome.localeCompare(b.conta.nome, "pt-BR")));
}

// Conta com dia de vencimento válido (1 a 31); sem ele a conta não tem data própria no período.
export const temVencimento = (c) => Number(c.dia) >= 1 && Number(c.dia) <= 31;

// Ordem do checklist de Contas: pela data em que cada conta vence dentro do período (de 20/10 a 19/11, o dia 25 vem antes do dia 5).
// Contas sem dia de vencimento vão para o fim; empate de data, pelo nome. Não mexe na lista original.
export function ordenarPorVencimento(itens) {
  return [...itens].sort((a, b) =>
    (temVencimento(a.conta) ? 0 : 1) - (temVencimento(b.conta) ? 0 : 1)
    || (a.data < b.data ? -1 : a.data > b.data ? 1 : 0)
    || a.conta.nome.localeCompare(b.conta.nome, "pt-BR"));
}

export function calcularPeriodo(p, { contas, periodos, gastos = [], feriados = [] }) {
  const itens = contasDoPeriodo(p, contas);
  const somar = (tipo) => itens.filter((i) => i.conta.tipo === tipo).reduce((s, i) => s + i.valor, 0);
  const fixas = somar("fixa");
  const variaveis = somar("variavel");
  const parceladas = somar("parcelada");
  // Imprevistos: com ciclo próprio, as faturas que vencem neste período (pelo limite cheio); sem ele, o limite do período.
  let teto, gastoTeto, tetoData, faturas = null;
  if (cicloDeFatura()) {
    faturas = faturasQueVencemEm(p, listaFaturas(periodos, gastos, hojeIso(), p.fim));
    teto = faturas.reduce((s, f) => s + f.teto, 0);
    gastoTeto = faturas.reduce((s, f) => s + totalGastosDoPeriodo(f, gastos), 0);
    tetoData = faturas.length ? faturas[0].vence : null;
  } else {
    teto = tetoDoPeriodo(p, periodos);
    gastoTeto = totalGastosDoPeriodo(p, gastos);
    tetoData = dataDoTeto(p);
  }
  const total = fixas + variaveis + parceladas + teto;
  const dias = diasUteisEntre(p.inicio, p.fim, feriados);
  // Imprevistos entra no checklist como uma linha a mais (chave "imprevistos" em pagas), pelo valor do limite.
  const tetoPago = (p.pagas || {}).imprevistos === true;
  const temTeto = teto > 0;
  const contasTotal = fixas + variaveis + parceladas + (temTeto ? teto : 0);
  const pago = itens.filter((i) => i.paga).reduce((s, i) => s + i.valor, 0) + (temTeto && tetoPago ? teto : 0);
  return {
    tetoPago, tetoData, faturas, p, itens, fixas, variaveis, parceladas, teto, gastoTeto, total,
    totalReal: total - teto + gastoTeto,
    contasTotal, pago, faltaPagar: contasTotal - pago,
    qtdContas: itens.length + (temTeto ? 1 : 0), qtdPagas: itens.filter((i) => i.paga).length + (temTeto && tetoPago ? 1 : 0),
    pagoPct: contasTotal > 0 ? Math.round((pago / contasTotal) * 100) : 0,
    dias,
    feriados: feriados.filter((d) => diaDaSemana(d) !== 0).length,
    porDia: dias ? Math.round(total / dias) : 0
  };
}

// ---------- Dívidas: derivadas das contas parceladas ----------
// Cada parcela de uma conta parcelada vira uma "dívida" para a aba Dívidas (que só acompanha o andamento).
// Parcelas até pagasAntes já estavam pagas; as seguintes estão pagas quando a conta foi marcada como paga no período em que vencem
// ou quando foram adiantadas (it.adiantadas).

// Quais parcelas de it estão pagas no fluxo normal (antes do cadastro ou marcadas em Contas) e quais foram adiantadas.
export function situacaoDaParcela(c, it, periodos) {
  const adiantadas = adiantadasDe(it);
  const normais = new Set();
  for (let k = 1; k <= it.total; k++) {
    if (adiantadas.has(k)) continue;
    if (k <= (it.pagasAntes || 0)) { normais.add(k); continue; }
    const ym = somarMeses(it.mesInicio, k - 1);
    if ((periodos || []).some((p) => p.pagas && p.pagas[c.id] === true && (dataDaConta(c, p) || "").slice(0, 7) === ym)) normais.add(k);
  }
  return { normais, adiantadas };
}

// "6/7 e 7/7", "5/7 a 9/12", "3/7, 6/7 e 7/7": junta parcelas seguidas para o texto não ficar enorme.
export function faixaParcelas(ks, total) {
  const ord = [...ks].sort((a, b) => a - b);
  const partes = [];
  for (let i = 0; i < ord.length;) {
    let j = i;
    while (j + 1 < ord.length && ord[j + 1] === ord[j] + 1) j++;
    if (j - i >= 2) partes.push(`${ord[i]}/${total} a ${ord[j]}/${total}`);
    else for (let n = i; n <= j; n++) partes.push(`${ord[n]}/${total}`);
    i = j + 1;
  }
  return partes.length > 1 ? `${partes.slice(0, -1).join(", ")} e ${partes[partes.length - 1]}` : (partes[0] || "");
}

export function derivarDividas(contas, periodos) {
  const saida = [];
  for (const c of contas || []) {
    if (c.tipo !== "parcelada") continue;
    const lista = c.parcelas || [];
    for (const it of lista) {
      const { normais, adiantadas } = situacaoDaParcela(c, it, periodos);
      const pagas = [...new Set([...normais, ...adiantadas.keys()])].sort((a, b) => a - b);
      saida.push({
        id: `${c.id}:${it.id}`, contaId: c.id,
        nome: lista.length > 1 ? it.nome : c.nome, grupo: lista.length > 1 ? c.nome : null,
        valorCentavos: it.valorCentavos, totalParcelas: it.total, mesInicio: it.mesInicio, pagas,
        adiantadas: [...adiantadas].map(([k, em]) => ({ k, em })).sort((a, b) => a.k - b.k),
        diaVencimento: c.dia || null
      });
    }
  }
  return saida;
}

// Resumo do teto: saldo, uso e quanto dá por dia até o fim do período.
// Com a fatura ligada, um período de Contas é trocado pela fatura de hoje (se ele contém hoje) ou pela do fim dele.
export function resumoTetoPeriodo(p, lista, gastos, hoje = hojeIso()) {
  if (cicloDeFatura() && !p.fatura) p = faturaQueContem(listaFaturas(lista, gastos, hoje, p.fim), periodoContem(p, hoje) ? hoje : p.fim) || p;
  const teto = tetoDoPeriodo(p, lista);
  const gasto = totalGastosDoPeriodo(p, gastos);
  const restante = teto - gasto;
  const pct = teto > 0 ? Math.min(100, Math.round((gasto / teto) * 100)) : (gasto > 0 ? 100 : 0);
  let porDia = null;
  if (periodoContem(p, hoje) && restante > 0) porDia = Math.floor(restante / (diasEntre(hoje, p.fim) + 1));
  return { p, teto, gasto, restante, pct, estourou: restante < 0, porDia, vence: p.fatura ? p.vence : dataDoTeto(p), qtdGastos: gastosDoPeriodo(p, gastos).length };
}

// Série do gráfico do Início: do período anterior ao atual em diante, completando com períodos previstos.
export function serieDePeriodos(lista, dados, tamanho = 8, hoje = hojeIso()) {
  if (!lista.length) return [];
  let i = lista.findIndex((p) => p.fim >= hoje);
  if (i === -1) i = lista.length;
  const saida = lista.slice(Math.max(0, i - 1), Math.max(0, i - 1) + tamanho);
  while (saida.length < tamanho) {
    const ult = saida.length ? saida[saida.length - 1] : lista[lista.length - 1];
    saida.push({ id: null, ...periodoSeguinte(ult), valores: {}, teto: null });
  }
  return saida.map((p) => ({
    ...calcularPeriodo(p, { ...dados, periodos: lista }),
    rotulo: rotuloPeriodo(p), curto: rotuloCurto(p), atual: periodoContem(p, hoje), previsto: !p.id
  }));
}

// ---------- Navegação entre períodos (usada em Contas e no Teto) ----------
// opcoes: { periodos, sel (período escolhido), aoEscolher(id), aoNovo(), aoEditar(p) }
// Também navega pelas faturas dos imprevistos: sem aoNovo (elas já existem), com textos próprios em "textos".
export function navegacaoPeriodos({ periodos, sel, aoEscolher, aoNovo = null, aoEditar, textos = {} }) {
  if (!periodos.length || !sel) {
    return h("div", { class: "ct-nav" },
      h("div", { class: "cartao vazio" },
        h("div", { class: "vazio-ico", html: icone("calendario", 30) }),
        h("h3", {}, "Crie o primeiro período"),
        h("p", { class: "sub" }, "As contas e os imprevistos são organizados por período, por exemplo de 20/10 a 19/11. Você escolhe o início e o fim."),
        h("button", { class: "btn primario", type: "button", onclick: () => aoNovo() }, "Criar período")));
  }
  const hoje = hojeIso();
  const idx = periodos.findIndex((p) => p.id === sel.id);
  const ultimo = idx === periodos.length - 1;
  const hojeEm = periodoDeHoje(periodos, hoje);
  const dica = textos.dica ? textos.dica(sel) : periodoContem(sel, hoje) ? "Este período" : hoje < sel.inicio ? "Período futuro" : "Período encerrado";
  const nome = textos.nome || "período";
  const criar = ultimo && aoNovo;

  const nos = [
    h("div", { class: "mes-nav" },
      h("button", {
        class: "mes-seta", type: "button", "aria-label": `${nome[0].toUpperCase()}${nome.slice(1)} anterior`,
        disabled: idx <= 0, onclick: () => aoEscolher(periodos[idx - 1].id), html: icone("esq", 20)
      }),
      h("label", { class: "mes-escolha" },
        h("span", { class: "mes-nome" }, rotuloPeriodo(sel)),
        h("span", { class: "mes-dica" }, dica),
        h("select", {
          class: "mes-select", "aria-label": `Escolher ${textos.artigo || "o"} ${nome}`,
          onchange: (e) => aoEscolher(e.target.value)
        }, periodos.map((p) => h("option", { value: p.id, selected: p.id === sel.id }, rotuloPeriodo(p))))),
      h("button", {
        class: "mes-seta", type: "button",
        "aria-label": criar ? "Criar o próximo período" : textos.proximo || "Próximo período",
        disabled: ultimo && !aoNovo,
        onclick: () => (criar ? aoNovo() : aoEscolher(periodos[idx + 1].id)),
        html: icone(criar ? "plus" : "dir", 20)
      }))
  ];
  const acoes = [];
  if (hojeEm && hojeEm.id !== sel.id) acoes.push(h("button", { class: "btn-sutil", type: "button", onclick: () => aoEscolher(hojeEm.id) }, "Ir para hoje"));
  if (!hojeEm && aoNovo) acoes.push(h("button", { class: "btn-sutil", type: "button", onclick: () => aoNovo() }, "Criar o período de hoje"));
  acoes.push(h("button", { class: "btn-sutil", type: "button", onclick: () => aoEditar(sel) }, textos.editar || "Editar datas"));
  nos.push(h("div", { class: "per-acoes" }, acoes));
  return h("div", { class: "ct-nav" }, nos);
}
