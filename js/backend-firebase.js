// Backend real: Firebase (login Google + Firestore com cache offline).
// Os módulos do Firebase só são baixados quando este arquivo é usado.

const CDN = "https://www.gstatic.com/firebasejs/10.14.1";
export const MAX_MEMBROS = 2;

export async function criarBackendFirebase() {
  const [{ initializeApp }, A, F, { firebaseConfig }] = await Promise.all([
    import(`${CDN}/firebase-app.js`),
    import(`${CDN}/firebase-auth.js`),
    import(`${CDN}/firebase-firestore.js`),
    import("../firebase-config.js")
  ]);

  const app = initializeApp(firebaseConfig);
  const auth = A.getAuth(app);
  const db = F.initializeFirestore(app, {
    // Guarda os dados no aparelho: o app abre offline e sincroniza quando a internet volta.
    localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() })
  });

  const paraUsuario = (u) =>
    u ? { uid: u.uid, nome: u.displayName || "", email: u.email || "" } : null;

  const gravarPerfil = (user, casaId) =>
    F.setDoc(F.doc(db, "users", user.uid), { casaId, nome: user.nome, email: user.email });

  const colecaoDividas = (casaId) => F.collection(db, "households", casaId, "debts");
  const colecaoContas = (casaId) => F.collection(db, "households", casaId, "bills");
  const docMes = (casaId, ym) => F.doc(db, "households", casaId, "months", ym);

  return {
    // ----- Conta e casa -----
    aoMudarLogin: (cb) => A.onAuthStateChanged(auth, (u) => cb(paraUsuario(u))),
    login: () => A.signInWithPopup(auth, new A.GoogleAuthProvider()),
    sair: () => A.signOut(auth),

    async casaDoUsuario(uid) {
      const snap = await F.getDoc(F.doc(db, "users", uid));
      return snap.exists() ? snap.data().casaId || null : null;
    },

    async criarCasa(user, nome, id) {
      await F.setDoc(F.doc(db, "households", id), {
        nome,
        members: [user.uid],
        criadoEm: F.serverTimestamp()
      });
      await gravarPerfil(user, id);
    },

    async entrarNaCasa(user, codigo) {
      const ref = F.doc(db, "households", codigo);
      const snap = await F.getDoc(ref);
      if (!snap.exists()) return { erro: "nao-existe" };
      const membros = snap.data().members || [];
      if (!membros.includes(user.uid)) {
        if (membros.length >= MAX_MEMBROS) return { erro: "cheia" };
        await F.updateDoc(ref, { members: F.arrayUnion(user.uid) });
      }
      await gravarPerfil(user, codigo);
      return { ok: true };
    },

    observarCasa(id, aoReceber, aoFalhar) {
      return F.onSnapshot(
        F.doc(db, "households", id),
        (snap) => {
          if (!snap.exists()) return;
          const d = snap.data();
          aoReceber({ nome: d.nome || "", membros: (d.members || []).length, diasUteis: d.diasUteis === true, fatura: d.fatura || null });
        },
        aoFalhar
      );
    },

    // Preferências da casa (valem para os dois): { diasUteis: boolean }
    salvarPreferencias(casaId, prefs) {
      return F.updateDoc(F.doc(db, "households", casaId), prefs);
    },

    // ----- Gastos do teto (households/{casa}/spendings/{id}) -----
    //   { valorCentavos, descricao, data: "AAAA-MM-DD" }
    observarGastos(casaId, aoReceber, aoFalhar) {
      return F.onSnapshot(
        F.collection(db, "households", casaId, "spendings"),
        (snap) => aoReceber(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        aoFalhar
      );
    },

    salvarGasto(casaId, id, dados) {
      if (id) return F.updateDoc(F.doc(db, "households", casaId, "spendings", id), dados);
      const ref = F.doc(F.collection(db, "households", casaId, "spendings"));
      return F.setDoc(ref, { ...dados, criadoEm: F.serverTimestamp() });
    },

    excluirGasto(casaId, id) {
      return F.deleteDoc(F.doc(db, "households", casaId, "spendings", id));
    },

    // ----- Investimentos (households/{casa}/investments/{id}) -----
    //   { tipo: "saldo" | "aporte" | "retirada", valorCentavos, data: "AAAA-MM-DD", nota: "", ordem: milissegundos }
    //   "saldo" = quanto a pessoa tem no total naquela data; "aporte" = dinheiro novo que entrou;
    //   "retirada" = dinheiro que saiu (a nota guarda a descrição).
    observarInvestimentos(casaId, aoReceber, aoFalhar) {
      return F.onSnapshot(
        F.collection(db, "households", casaId, "investments"),
        (snap) => aoReceber(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        aoFalhar
      );
    },

    salvarInvestimento(casaId, id, dados) {
      if (id) return F.updateDoc(F.doc(db, "households", casaId, "investments", id), dados);
      const ref = F.doc(F.collection(db, "households", casaId, "investments"));
      return F.setDoc(ref, { ...dados, criadoEm: F.serverTimestamp() });
    },

    excluirInvestimento(casaId, id) {
      return F.deleteDoc(F.doc(db, "households", casaId, "investments", id));
    },

    // ----- Metas de investimento (households/{casa}/investmentGoals/{id}) -----
    //   { nome, alvoCentavos, prazo: "AAAA-MM-DD" | null }
    observarMetas(casaId, aoReceber, aoFalhar) {
      return F.onSnapshot(
        F.collection(db, "households", casaId, "investmentGoals"),
        (snap) => aoReceber(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        aoFalhar
      );
    },

    salvarMeta(casaId, id, dados) {
      if (id) return F.updateDoc(F.doc(db, "households", casaId, "investmentGoals", id), dados);
      const ref = F.doc(F.collection(db, "households", casaId, "investmentGoals"));
      return F.setDoc(ref, { ...dados, criadoEm: F.serverTimestamp() });
    },

    excluirMeta(casaId, id) {
      return F.deleteDoc(F.doc(db, "households", casaId, "investmentGoals", id));
    },

    // ----- Feriados da casa (households/{casa}/holidays/{AAAA-MM-DD}) -----
    //   { nome, tipo: "extra" | "removido" }
    // ----- Faturas dos imprevistos (households/{casa}/faturas/{AAAA-MM}) -----
    //   { fechamento: "AAAA-MM-DD" (só nesta fatura), teto: centavos (desta fatura em diante) }
    observarFaturas(casaId, aoReceber, aoFalhar) {
      return F.onSnapshot(
        F.collection(db, "households", casaId, "faturas"),
        (snap) => {
          const mapa = {};
          snap.docs.forEach((d) => { mapa[d.id] = d.data(); });
          aoReceber(mapa);
        },
        aoFalhar
      );
    },

    // Campo com null volta ao padrão (apaga o ajuste).
    salvarFatura(casaId, id, dados) {
      const campos = {};
      for (const [k, v] of Object.entries(dados)) campos[k] = v === null ? F.deleteField() : v;
      return F.setDoc(F.doc(db, "households", casaId, "faturas", id), campos, { merge: true });
    },

    observarFeriados(casaId, aoReceber, aoFalhar) {
      return F.onSnapshot(
        F.collection(db, "households", casaId, "holidays"),
        (snap) => {
          const mapa = {};
          snap.docs.forEach((d) => { mapa[d.id] = d.data(); });
          aoReceber(mapa);
        },
        aoFalhar
      );
    },

    salvarFeriado(casaId, data, dados) {
      return F.setDoc(F.doc(db, "households", casaId, "holidays", data), dados);
    },

    excluirFeriado(casaId, data) {
      return F.deleteDoc(F.doc(db, "households", casaId, "holidays", data));
    },

    // ----- Dívidas -----
    // Documento: { nome, valorCentavos, totalParcelas, mesInicio: "AAAA-MM", pagas: [1, 2, ...] }
    observarDividas(casaId, aoReceber, aoFalhar) {
      return F.onSnapshot(
        colecaoDividas(casaId),
        (snap) => aoReceber(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        aoFalhar
      );
    },

    // Não espera o servidor: com o cache offline a tela atualiza na hora e sincroniza depois.
    salvarDivida(casaId, id, dados) {
      if (id) return F.updateDoc(F.doc(db, "households", casaId, "debts", id), dados);
      const ref = F.doc(colecaoDividas(casaId));
      return F.setDoc(ref, { ...dados, criadoEm: F.serverTimestamp() });
    },

    excluirDivida(casaId, id) {
      return F.deleteDoc(F.doc(db, "households", casaId, "debts", id));
    },

    // arrayUnion/arrayRemove: se vocês dois marcarem ao mesmo tempo, nada se perde.
    marcarParcela(casaId, id, numero, pago) {
      return F.updateDoc(F.doc(db, "households", casaId, "debts", id), {
        pagas: pago ? F.arrayUnion(numero) : F.arrayRemove(numero)
      });
    },

    // ----- Contas do mês -----
    // Conta recorrente (households/{casa}/bills/{id}):
    //   { nome, tipo: "fixa" | "variavel", valorCentavos, inicio: "AAAA-MM", fim: "AAAA-MM" | null, dia: 1..31 | null }
    observarContas(casaId, aoReceber, aoFalhar) {
      return F.onSnapshot(
        colecaoContas(casaId),
        (snap) => aoReceber(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
        aoFalhar
      );
    },

    salvarConta(casaId, id, dados) {
      if (id) return F.updateDoc(F.doc(db, "households", casaId, "bills", id), dados);
      const ref = F.doc(colecaoContas(casaId));
      return F.setDoc(ref, { ...dados, criadoEm: F.serverTimestamp() });
    },

    excluirConta(casaId, id) {
      return F.deleteDoc(F.doc(db, "households", casaId, "bills", id));
    },

    // Dados de cada período (households/{casa}/months/{id}):
    //   { inicio: "AAAA-MM-DD", fim: "AAAA-MM-DD", valores: { [idDaConta]: centavos }, teto: centavos }
    // Documentos antigos "AAAA-MM" (sem inicio/fim) valem como o mês inteiro.
    // "valores" guarda o valor real de um mês (energia, água...) ou um reajuste só daquele mês.
    observarMeses(casaId, aoReceber, aoFalhar) {
      return F.onSnapshot(
        F.collection(db, "households", casaId, "months"),
        (snap) => {
          const mapa = {};
          snap.docs.forEach((d) => { mapa[d.id] = d.data(); });
          aoReceber(mapa);
        },
        aoFalhar
      );
    },

    // centavos = null volta ao valor padrão da conta.
    salvarValorMes(casaId, ym, contaId, centavos) {
      return F.setDoc(
        docMes(casaId, ym),
        { valores: { [contaId]: centavos === null ? F.deleteField() : centavos } },
        { merge: true }
      );
    },

    salvarTeto(casaId, id, centavos) {
      return F.setDoc(docMes(casaId, id), { teto: centavos }, { merge: true });
    },

    // Marca a conta como paga (ou desmarca) no período. Fica em pagas: { [idDaConta]: true }.
    salvarPaga(casaId, id, contaId, paga) {
      return F.setDoc(docMes(casaId, id), { pagas: { [contaId]: paga ? true : F.deleteField() } }, { merge: true });
    },

    // Período criado na mão: { inicio: "AAAA-MM-DD", fim: "AAAA-MM-DD" }. O id é livre (começa com a data de início).
    salvarPeriodo(casaId, id, dados) {
      return F.setDoc(docMes(casaId, id), dados, { merge: true });
    },

    excluirPeriodo(casaId, id) {
      return F.deleteDoc(docMes(casaId, id));
    }
  };
}
