/* Central de Gestão de Sinistros — Versão 5
   Persistência local via localStorage sem dependências externas ou Supabase. */
(() => {
  "use strict";

  const DB_KEY = "centralSinistros_v1";
  const DB_BACKUP_KEY = "centralSinistros_v4_backup_snapshot";

  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];

  const money = (v) =>
    Number(v || 0).toLocaleString("pt-BR", {
      style: "currency",
      currency: "BRL",
    });

  const parseMoney = (v) => {
    if (typeof v === "number") return Number.isFinite(v) ? v : 0;
    const raw = String(v ?? "").trim().replace(/[^0-9,.-]/g, "");
    if (!raw) return 0;
    const normalized = raw.includes(",")
      ? raw.replace(/\./g, "").replace(",", ".")
      : raw.match(/^\d{1,3}(\.\d{3})+$/)
        ? raw.replace(/\./g, "")
        : raw;
    const value = Number(normalized);
    return Number.isFinite(value) ? value : 0;
  };

  // Divisão exata em centavos; diferença distribuída nas primeiras parcelas
  const splitInstallmentsFirstWeighted = (totalAmount, count) => {
    const totalCents = Math.round((Number(totalAmount) || 0) * 100);
    const qty = Math.max(1, Math.floor(Number(count) || 1));
    const baseCents = Math.floor(totalCents / qty);
    const remainder = totalCents - baseCents * qty;
    return Array.from({ length: qty }, (_, idx) => {
      const cents = baseCents + (idx < remainder ? 1 : 0);
      return Number((cents / 100).toFixed(2));
    });
  };

  const installmentBreakdown = (value, count) => {
    const parts = splitInstallmentsFirstWeighted(value, count);
    return {
      parts,
      first: parts[0] || 0,
      regular: parts[parts.length - 1] || 0,
      count: parts.length,
    };
  };

  const date = (v) => {
    if (!v) return "—";
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) {
      const d = new Date(v + "T12:00:00");
      return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("pt-BR");
    }
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleDateString("pt-BR");
  };

  const today = () => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  };

  const addDaysISO = (isoDate, days) => {
    if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return "";
    const d = new Date(isoDate + "T12:00:00");
    if (Number.isNaN(d.getTime())) return "";
    d.setDate(d.getDate() + Number(days || 0));
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  };

  const diffDaysISO = (targetISO, baseISO = today()) => {
    if (!targetISO || !baseISO) return null;
    const t = new Date(targetISO + "T12:00:00");
    const b = new Date(baseISO + "T12:00:00");
    if (Number.isNaN(t.getTime()) || Number.isNaN(b.getTime())) return null;
    return Math.round((t.getTime() - b.getTime()) / 86400000);
  };

  const esc = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c]
    );

  const uid = () =>
    Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  const normalizeDriverKey = (name) =>
    String(name ?? "")
      .trim()
      .replace(/\s+/g, " ")
      .toLocaleLowerCase("pt-BR");

  const displayDriverName = (name) =>
    String(name ?? "")
      .trim()
      .replace(/\s+/g, " ");

  const emptyDB = () => ({
    schemaVersion: 5,
    cases: [],
    documents: [],
    payments: [],
    policies: [],
    activities: [],
    brokers: [],
    contasOC: [],
    ocAlertsLog: [],
    settings: {
      theme: "light",
      demoDismissed: false,
      caseView: "cards",
      boardStageOrder: [],
      hiddenBoardStages: [],
    },
  });

  function legacyThirdsSafe(c) {
    if (!c || (!c.thirdName && !c.thirdPlate && !c.thirdDocument)) return [];
    return [
      {
        name: c.thirdName || "",
        document: c.thirdDocument || "",
        phone: c.thirdPhone || "",
        plate: c.thirdPlate || "",
        model: c.thirdVehicleModel || "",
        vehicleType: c.thirdVehicleType || "",
        budget: parseMoney(c.thirdBudget),
        damage: c.thirdDamage || "",
      },
    ];
  }

  function migrateCaseRecord(c, brokersList = []) {
    if (!c || typeof c !== "object") return null;
    const migrated = { ...c };
    migrated.id = migrated.id || uid();
    migrated.protocol = String(migrated.protocol ?? "").trim();
    if (migrated.boardStage === "Pendente orçamento") {
      migrated.boardStage = "Em análise";
    }
    if (migrated.boardStage === "Outros") {
      migrated.boardStage = "Finalizado ou Apenas registro";
    }
    if (migrated.status === "com a corretora") {
      migrated.status = "Com a corretora";
    }
    if (migrated.responsibility === "Responsabilidade do terceiro") {
      migrated.responsibility = "Culpa do terceiro";
    }
    if (!migrated.nature && migrated.naturezaev) {
      migrated.nature = migrated.naturezaev;
    }
    if (!Array.isArray(migrated.thirdParties)) {
      migrated.thirdParties = legacyThirdsSafe(migrated);
    }
    const oldBroker = brokersList.find((b) => b && b.caseId === migrated.id) || {};
    const existingBrokerFlow = migrated.flows?.broker || {};
    const syncedInsurer = String(
      migrated.insurer ?? existingBrokerFlow.insurer ?? oldBroker.insurer ?? ""
    ).trim();
    const syncedInsurerProtocol = String(
      migrated.insurerProtocol ?? existingBrokerFlow.number ?? oldBroker.number ?? ""
    ).trim();

    migrated.insurer = syncedInsurer;
    migrated.insurerProtocol = syncedInsurerProtocol;
    migrated.deductionAmount = parseMoney(migrated.deductionAmount);
    migrated.deductionNotes = String(migrated.deductionNotes ?? "");
    migrated.deductionExtra = String(migrated.deductionExtra ?? "");

    migrated.flows = {
      broker: {
        ...(oldBroker.insurer || oldBroker.number || oldBroker.status
          ? {
              insurer: oldBroker.insurer || "",
              number: oldBroker.number || "",
              status: oldBroker.status || "",
              coverage: oldBroker.coverage || "",
              notes: oldBroker.notes || "",
              openedAt: oldBroker.sentAt || "",
            }
          : {}),
        ...existingBrokerFlow,
        insurer: syncedInsurer,
        number: syncedInsurerProtocol,
      },
      legal: {
        ...(migrated.legalStatus
          ? { status: migrated.legalStatus, notes: migrated.legalNotes || "" }
          : {}),
        ...(migrated.flows?.legal || {}),
      },
      negotiations: Array.isArray(migrated.flows?.negotiations)
        ? migrated.flows.negotiations
        : [],
      internal: {
        ...(migrated.internalResponsible
          ? {
              responsible: migrated.internalResponsible,
              deadline: migrated.internalDeadline,
              actions: migrated.containment,
              pending: migrated.internalNotes,
              status: migrated.status,
            }
          : {}),
        ...(migrated.flows?.internal || {}),
      },
    };
    return migrated;
  }

  function migratePolicyRecord(p) {
    if (!p || typeof p !== "object") return null;
    const start = p.startDate || "";
    const end = p.endDate || "";
    const vigencia =
      p.vigencia ||
      (start && end
        ? `${start.slice(8, 10)}/${start.slice(5, 7)}/${start.slice(0, 4)} a ${end.slice(8, 10)}/${end.slice(5, 7)}/${end.slice(0, 4)}`
        : "");
    return {
      ...p,
      id: p.id || uid(),
      referenceMonth: p.referenceMonth || (start ? start.slice(5, 7) : ""),
      type: p.type || p.insuranceType || "",
      insuranceName: p.insuranceName || p.type || "",
      insurer: p.insurer || "",
      brokerName: p.brokerName || "",
      vigencia,
      startDate: start,
      endDate: end,
      insured: p.insured || "",
      value: parseMoney(p.value),
      installments: Math.max(1, Math.floor(Number(p.installments) || 1)),
      installmentPlan: p.installmentPlan || "",
      responsible: p.responsible || "",
      paid2026: parseMoney(p.paid2026),
      notes: p.notes || "",
      renewed: !!p.renewed,
      renewalAmount: parseMoney(p.renewalAmount),
    };
  }

  function computeOcInstallmentStatus(inst) {
    if (!inst) return "A vencer";
    if (inst.status === "Paga") return "Paga";
    if (inst.status === "Aguardando confirmação") {
      if (inst.dueDate && inst.dueDate < today()) return "Aguardando confirmação";
      return "Aguardando confirmação";
    }
    if (inst.dueDate && inst.dueDate < today()) return "Vencida";
    return "A vencer";
  }

  function normalizeBoletoStatus(val) {
    const s = String(val || "").trim();
    if (s === "Todos recebidos" || s === "Todos os boletos recebidos") {
      return "Todos recebidos";
    }
    return "Ainda faltam boletos chegar";
  }

  function migrateContaOc(note) {
    if (!note || typeof note !== "object") return null;
    const totalValue = parseMoney(note.totalValue);
    const installments = Array.isArray(note.installments)
      ? note.installments.map((inst, idx) => ({
          id: String(inst.id || uid()),
          number: inst.number || idx + 1,
          amount: parseMoney(inst.amount),
          dueDate: inst.dueDate || "",
          status: inst.status || "A vencer",
          paidDate: inst.paidDate || "",
        }))
      : [];
    return {
      id: String(note.id || uid()),
      noteNumber: String(note.noteNumber || "").trim(),
      company: note.company || "Buzin",
      supplier: String(note.supplier || "").trim(),
      supplierDoc: String(note.supplierDoc || "").trim(),
      issueDate: note.issueDate || today(),
      paymentCondition: String(note.paymentCondition || "").trim(),
      totalValue,
      installmentCount: installments.length || Math.max(1, Number(note.installmentCount) || 1),
      costCenter: note.costCenter || "LBM",
      notes: String(note.notes || "").trim(),
      boletoStatus: normalizeBoletoStatus(note.boletoStatus),
      installments,
      createdAt: note.createdAt || new Date().toISOString(),
      updatedAt: note.updatedAt || new Date().toISOString(),
    };
  }

  function loadDB() {
    try {
      const raw = localStorage.getItem(DB_KEY);
      if (!raw) return emptyDB();
      // Salva snapshot preventivo antes de migrar para garantir zero perda
      if (!localStorage.getItem(DB_BACKUP_KEY)) {
        try {
          localStorage.setItem(DB_BACKUP_KEY, raw);
        } catch (_) {}
      }
      const stored = JSON.parse(raw);
      if (!stored || typeof stored !== "object") return emptyDB();

      const data = { ...emptyDB(), ...stored };
      data.schemaVersion = 5;
      data.settings = { ...emptyDB().settings, ...(stored.settings || {}) };

      [
        "cases",
        "documents",
        "payments",
        "policies",
        "activities",
        "brokers",
        "contasOC",
        "ocAlertsLog",
      ].forEach((k) => {
        if (!Array.isArray(data[k])) data[k] = [];
      });

      data.cases = data.cases
        .map((c) => migrateCaseRecord(c, data.brokers))
        .filter(Boolean);
      data.policies = data.policies.map(migratePolicyRecord).filter(Boolean);
      data.contasOC = data.contasOC.map(migrateContaOc).filter(Boolean);

      return data;
    } catch (e) {
      console.error("Erro ao carregar localStorage, tentando backup preventivo:", e);
      try {
        const fallback = JSON.parse(localStorage.getItem(DB_BACKUP_KEY) || "null");
        if (fallback && Array.isArray(fallback.cases)) {
          return { ...emptyDB(), ...fallback };
        }
      } catch (_) {}
      return emptyDB();
    }
  }

  let db = loadDB();
  let editingId = null;
  let currentId = null;
  let lastCaseRows = [];
  let toastTimer = null;
  let expandedOcNotes = new Set();

  function saveDB() {
    try {
      db.schemaVersion = 5;
      localStorage.setItem(DB_KEY, JSON.stringify(db));
      window.dispatchEvent(new CustomEvent("central:salvo", { detail: structuredClone(db) }));
      return true;
    } catch (e) {
      console.error("Erro ao salvar no localStorage:", e);
      notify("Erro ao salvar no armazenamento local. Exporte um backup JSON.");
      return false;
    }
  }

  function notify(msg) {
    const t = $("#toast");
    if (!t) return;
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 3200);
  }

  function logActivity(caseId, type, detail, responsible = "") {
    db.activities.unshift({
      id: uid(),
      caseId,
      type,
      detail,
      responsible,
      at: new Date().toISOString(),
    });
  }

  function getCase(id) {
    return db.cases.find((c) => c.id === id);
  }

  const DEFAULT_BOARD_STAGES = ["Todos os sinistros"];

  let BOARD_STAGES = [...DEFAULT_BOARD_STAGES];

  function inferredBoardStage(c) {
    if (
      c.responsibility === "Culpa do terceiro" ||
      c.responsibility === "Responsabilidade do terceiro"
    ) {
      return "Culpa terceiro";
    }
    if (c.boRequired === "Sim" && c.boDone !== "Sim") return "Pendente BO";
    if (
      c.status === "Com a corretora" ||
      c.flows?.broker?.status ||
      c.insurerProtocol ||
      db.brokers.some((b) => b.caseId === c.id)
    ) {
      return "Processo com a seguradora";
    }
    if (c.status === "Finalizado") return "Finalizado ou Apenas registro";
    return "Em análise";
  }

  function workflowGroup(c) {
    // Campo legado mantido para compatibilidade com registros antigos; a interface não usa nichos.
    return "Todos os sinistros";
  }

  function syncInsurerFields(record, insurerVal, protocolVal) {
    if (!record) return;
    const insurer = String(insurerVal ?? "").trim();
    const insurerProtocol = String(protocolVal ?? "").trim();
    record.insurer = insurer;
    record.insurerProtocol = insurerProtocol;
    record.flows ||= { broker: {}, legal: {}, negotiations: [], internal: {} };
    record.flows.broker = {
      ...(record.flows.broker || {}),
      insurer,
      number: insurerProtocol,
      updatedAt: new Date().toISOString(),
    };
    const legacy = db.brokers.find((b) => b.caseId === record.id);
    if (legacy) {
      legacy.insurer = insurer;
      legacy.number = insurerProtocol;
      legacy.updatedAt = new Date().toISOString();
    } else if (insurer || insurerProtocol) {
      db.brokers.push({
        id: uid(),
        caseId: record.id,
        insurer,
        number: insurerProtocol,
        status: record.flows.broker.status || "Aberto no portal",
        sentAt: today(),
        updatedAt: new Date().toISOString(),
      });
    }
  }

  function formatCaseHeaderTitle(c) {
    const insProto = c.insurerProtocol || c.flows?.broker?.number || "";
    const insName = c.insurer || c.flows?.broker?.insurer || "";
    if (insProto && insName) return `${c.protocol} · Seguradora (${insName}): ${insProto}`;
    if (insProto) return `${c.protocol} · Seguradora: ${insProto}`;
    if (insName) return `${c.protocol} · ${insName}`;
    return c.protocol || "—";
  }

  function populateYearSelects() {
    const caseYears = db.cases.map((c) => (c.eventDate || "").slice(0, 4)).filter(Boolean);
    const policyYears = db.policies.map((p) => (p.startDate || "").slice(0, 4)).filter(Boolean);
    const ocYears = db.contasOC.flatMap((n) => [
      (n.issueDate || "").slice(0, 4),
      ...(n.installments || []).map((i) => (i.dueDate || "").slice(0, 4)),
    ]).filter(Boolean);

    const allYears = [...new Set([...caseYears, ...policyYears, ...ocYears, String(new Date().getFullYear())])]
      .sort()
      .reverse();

    ["yearFilter", "indicatorYear", "dashboardYearFilter", "ocFilterYear"].forEach((id) => {
      const el = $("#" + id);
      if (!el) return;
      const prev = el.value;
      el.innerHTML =
        '<option value="">Todos os anos</option>' +
        allYears.map((y) => `<option value="${y}">${y}</option>`).join("");
      if (allYears.includes(prev)) el.value = prev;
    });

    const stageField = $("#caseBoardStageField");
    if (stageField) {
      const prevStage = stageField.value;
      stageField.innerHTML = BOARD_STAGES.map(
        (s) => `<option value="${esc(s)}">${esc(s)}</option>`
      ).join("");
      if (BOARD_STAGES.includes(prevStage)) stageField.value = prevStage;
    }
  }

  function toggleBrokerTrackVisibility() {
    const statusVal = $("#caseStatusField")?.value || "";
    const wrap = $("#brokerTrackFieldWrap");
    if (!wrap) return;
    const show = statusVal === "Com a corretora";
    wrap.classList.toggle("hidden", !show);
    if (!show && $("#caseBrokerTrackField")) {
      $("#caseBrokerTrackField").value = "";
    }
  }

  function setView(name) {
    $$(".page").forEach((p) => p.classList.toggle("active", p.id === "view-" + name));
    $$(".nav-item[data-view]").forEach((b) =>
      b.classList.toggle("active", b.dataset.view === name)
    );
    $("#pageName").textContent =
      {
        novo: editingId ? "Editar sinistro" : "Novo sinistro",
        detail: "Detalhes do sinistro",
        dashboard: "Dashboard",
        sinistros: "Sinistros",
        juridico: "Processos jurídicos",
        apolices: "Seguros e apólices",
        contasoc: "Contas – Nota Fiscal Simplificada OC",
        indicadores: "Indicadores",
        config: "Configurações",
      }[name] || name;

    $("#sidebar")?.classList.remove("open");
    populateYearSelects();

    if (name === "dashboard") renderDashboard();
    if (name === "sinistros") renderCases();
    if (name === "juridico") renderLegal();
    if (name === "apolices") renderPolicies();
    if (name === "contasoc") renderContasOc();
    if (name === "indicadores") renderIndicators();
  }

  function openNew() {
    const form = $("#caseForm");
    if (!form) {
      notify("Não foi possível abrir o formulário.");
      return;
    }
    editingId = null;
    form.reset();
    populateYearSelects();
    $("#formTitle").textContent = "Novo sinistro";
    $("#btnOpenDetailFromEdit")?.classList.add("hidden");
    $("#protocolField").value = "";
    $('input[name="eventDate"]').value = today();
    $('input[name="thirdCount"]').value = 0;
    if ($("#deductionAmount")) $("#deductionAmount").value = "R$ 0,00";
    if ($("#caseStatusField")) $("#caseStatusField").value = "Em análise";
    if ($("#caseBoardStageField")) $("#caseBoardStageField").value = BOARD_STAGES[0] || "Em análise";
    toggleBrokerTrackVisibility();
    renderThirdPartyCards([]);
    toggleThird();
    setView("novo");
    updateCommunicationPreview();
    $("#protocolField").focus();
  }

  function editCase(id) {
    const c = getCase(id);
    if (!c) return;
    editingId = id;
    currentId = id;
    populateYearSelects();
    $("#caseForm").reset();
    const insProto = c.insurerProtocol || c.flows?.broker?.number || "";
    $("#formTitle").innerHTML = `Editar sinistro ${esc(c.protocol)}${
      insProto
        ? ` <span class="insurer-protocol-title">· PROTOCOLO SEGURADORA: ${esc(insProto)}</span>`
        : ""
    }`;
    $("#btnOpenDetailFromEdit")?.classList.remove("hidden");

    Object.entries(c).forEach(([k, v]) => {
      const el = $(`[name="${k}"]`);
      if (el && (typeof v !== "object" || v === null)) {
        if (k === "deductionAmount") {
          el.value = money(parseMoney(v));
        } else {
          el.value = v ?? "";
        }
      }
    });

    if (!c.nature && c.naturezaev && $('[name="nature"]')) {
      $('[name="nature"]').value = c.naturezaev;
    }
    const descriptionField = $('textarea[name="description"]');
    if (descriptionField) descriptionField.value = c.description ?? "";
    $("#protocolField").value = c.protocol || "";

    if ($("#caseInsurerField")) {
      $("#caseInsurerField").value = c.insurer || c.flows?.broker?.insurer || "";
    }
    if ($("#caseInsurerProtocolField")) {
      $("#caseInsurerProtocolField").value = insProto;
    }
    if ($("#caseStatusField")) {
      $("#caseStatusField").value = c.status || "Em andamento";
    }
    toggleBrokerTrackVisibility();
    if ($("#caseBrokerTrackField")) {
      $("#caseBrokerTrackField").value = c.brokerTrack || "";
    }
    if ($("#caseBoardStageField")) {
      $("#caseBoardStageField").value = workflowGroup(c);
    }

    renderThirdPartyCards(c.thirdParties || legacyThirdsSafe(c));
    Object.entries(c.damage || {}).forEach(([k, v]) => {
      const el = $$("#damageChecks input").find((x) => x.value === k);
      if (el) el.checked = !!v;
    });

    toggleThird();
    setView("novo");
    updateCommunicationPreview();
  }

  function formData() {
    const fd = new FormData($("#caseForm"));
    const o = {};
    for (const [k, v] of fd.entries()) o[k] = v;
    $$("#damageChecks input").forEach((x) => {
      o.damage ??= {};
      o.damage[x.value] = x.checked;
    });
    ["thirdCount", "thirdBudget", "cargoValue", "deductionAmount"].forEach(
      (k) => (o[k] = parseMoney(o[k]))
    );
    o.coordinates = [o.latitude, o.longitude].filter(Boolean).join(", ");
    o.thirdParties = readThirdPartyCards();
    o.thirdCount = o.thirdParties.length;
    if (o.thirdParties.length) {
      o.thirdName = o.thirdParties.map((t) => t.name).filter(Boolean).join(" / ");
      o.thirdPlate = o.thirdParties.map((t) => t.plate).filter(Boolean).join(" / ");
      o.thirdBudget = o.thirdParties.reduce((a, t) => a + Number(t.budget || 0), 0);
    } else {
      o.thirdName = "";
      o.thirdPlate = "";
      o.thirdBudget = 0;
    }
    return o;
  }

  function validateStep(allowPartial = false) {
    const form = $("#caseForm");
    const protocolField = $("#protocolField");
    if (protocolField && !protocolField.value.trim()) {
      protocolField.value = `PROC-${Date.now()}`;
    }
    if (allowPartial) return true;
    for (const el of $$("input[required],select[required]", form)) {
      if (!String(el.value || "").trim()) {
        el.focus();
        notify("Preencha todos os campos obrigatórios (*).");
        return false;
      }
    }
    return true;
  }

  function safeFolderPart(value) {
    return String(value || "")
      .trim()
      .replace(/[\\/:*?"<>|]/g, "-")
      .replace(/[. ]+$/g, "")
      .replace(/\s+/g, " ")
      .toUpperCase();
  }

  function folderNameFor(data) {
    const d = data.eventDate
      ? (() => {
          const [y, m, day] = data.eventDate.split("-");
          return `${day}.${m}.${y.slice(-2)}`;
        })()
      : "SEM DATA";
    return [
      data.protocol,
      data.plate || "SEM PLACA",
      d,
      data.driver || "SEM MOTORISTA",
      data.nature || "EVENTO",
    ]
      .map(safeFolderPart)
      .join(" - ");
  }

  function oldStatusForSave(id) {
    return id ? (getCase(id)?.status || "Em andamento") : "Em andamento";
  }

  function saveCase(e, allowPartial = false) {
    e?.preventDefault();
    if (!validateStep(allowPartial)) return;
    const data = formData();
    data.protocol = String(data.protocol || `PROC-${Date.now()}`).trim();
    data.status = data.status || (oldStatusForSave(editingId) || "Em andamento");

    const duplicate = db.cases.find(
      (c) =>
        String(c.protocol || "").trim().toLowerCase() === data.protocol.toLowerCase() &&
        c.id !== editingId
    );
    if (duplicate) {
      notify("Este protocolo já está cadastrado. Informe outro número.");
      $("#protocolField").focus();
      return;
    }

    const old = editingId ? getCase(editingId) : null;
    const flows = {
      broker: { ...(old?.flows?.broker || {}) },
      legal: { ...(old?.flows?.legal || {}) },
      negotiations: [...(old?.flows?.negotiations || [])],
      internal: { ...(old?.flows?.internal || {}) },
    };

    const record = {
      ...old,
      ...data,
      id: editingId || uid(),
      flows,
      createdAt: old?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      folderName: folderNameFor(data),
      protocol: data.protocol,
      deductionAmount: parseMoney(data.deductionAmount),
      deductionNotes: "",
      deductionExtra: "",
    };

    syncInsurerFields(record, data.insurer, data.insurerProtocol);

    if (editingId) {
      db.cases = db.cases.map((c) => (c.id === editingId ? record : c));
      logActivity(record.id, "Cadastro editado", "Informações do sinistro atualizadas");
      if (old.status !== record.status) {
        logActivity(
          record.id,
          "Situação alterada",
          `${old.status || "Não informado"} → ${record.status || "Não informado"}`
        );
      }
      if (parseMoney(old.deductionAmount) !== record.deductionAmount) {
        logActivity(
          record.id,
          "Desconto do motorista atualizado",
          `${money(old.deductionAmount)} → ${money(record.deductionAmount)}`
        );
      }
      if (
        (old.insurer || "") !== record.insurer ||
        (old.insurerProtocol || "") !== record.insurerProtocol
      ) {
        logActivity(
          record.id,
          "Seguradora/Protocolo atualizado",
          `${record.insurer || "Sem seguradora"} · Protocolo: ${record.insurerProtocol || "—"}`
        );
      }
    } else {
      db.cases.unshift(record);
      logActivity(record.id, "Cadastro criado", `Protocolo ${record.protocol} cadastrado`);
      if (record.deductionAmount > 0) {
        logActivity(
          record.id,
          "Desconto do motorista registrado",
          `${record.driver || "Motorista"}: ${money(record.deductionAmount)}`
        );
      }
    }

    if (!saveDB()) return;
    currentId = record.id;
    editingId = null;
    renderAll();
    showDetail(record.id);
    notify(old ? "Sinistro atualizado com sucesso." : "Sinistro cadastrado com sucesso.");
  }

  function toggleThird() {
    const yes = $("#hasThird")?.value === "Sim";
    $("#thirdFields")?.classList.toggle("visible", !!yes);
    if (!yes) {
      if ($('input[name="thirdCount"]')) $('input[name="thirdCount"]').value = 0;
      renderThirdPartyCards([]);
    } else {
      const n = Math.max(1, Number($("#thirdCount")?.value || 1));
      if ($("#thirdCount")) $("#thirdCount").value = n;
      if (!$("#thirdPartyCards")?.children.length) {
        renderThirdPartyCards(Array.from({ length: n }, () => ({})));
      }
    }
  }

  function renderThirdPartyCards(items) {
    const box = $("#thirdPartyCards");
    if (!box) return;
    const count =
      $("#hasThird")?.value === "Sim"
        ? Math.max(1, Number($("#thirdCount")?.value || items.length || 1))
        : 0;
    const arr = Array.from({ length: count }, (_, i) => items[i] || {});
    box.innerHTML = arr
      .map(
        (t, i) =>
          `<div class="third-party-card"><div class="subsection-title">Terceiro ${i + 1}</div><div class="field-grid"><label>Nome / razão social <input data-third="name" value="${esc(t.name || "")}"></label><label>Telefone <input data-third="phone" value="${esc(t.phone || "")}"></label><label>Placa <input data-third="plate" value="${esc(t.plate || "")}"></label><label>Modelo do veículo do terceiro <input data-third="model" value="${esc(t.model || "")}"></label><input type="hidden" data-third="document" value="${esc(t.document || "")}"><input type="hidden" data-third="vehicleType" value="${esc(t.vehicleType || "")}"><input type="hidden" data-third="damage" value="${esc(t.damage || "")}"><label>Orçamento (R$) <input data-third="budget" type="text" inputmode="decimal" placeholder="R$ 0,00" value="${esc(t.budget !== undefined && t.budget !== "" ? money(parseMoney(t.budget)) : "")}"></label></div></div>`
      )
      .join("");
  }

  function readThirdPartyCards() {
    return $$("#thirdPartyCards .third-party-card")
      .map((card) => {
        const o = {};
        $$("[data-third]", card).forEach((el) => {
          o[el.dataset.third] =
            el.dataset.third === "budget" ? parseMoney(el.value) : el.value.trim();
        });
        return o;
      })
      .filter((o) => Object.values(o).some(Boolean));
  }

  // ==================== MOTORISTAS & DESCONTOS ====================
  function computeDriverDeductionsSummary(casesList) {
    const map = new Map();
    const history = [];

    casesList.forEach((c) => {
      const amount = parseMoney(c.deductionAmount);
      if (amount <= 0) return;

      const rawName = displayDriverName(c.driver) || "Motorista não informado";
      const key = normalizeDriverKey(rawName) || "nao_informado";
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
        existing.total = Number((existing.total + amount).toFixed(2));
        existing.protocols.push(c.protocol);
      } else {
        map.set(key, {
          driver: rawName,
          count: 1,
          total: Number(amount.toFixed(2)),
          protocols: [c.protocol],
        });
      }

      history.push({
        id: c.id,
        protocol: c.protocol,
        eventDate: c.eventDate,
        driver: rawName,
        plate: c.plate || "—",
        amount: Number(amount.toFixed(2)),
        notes: c.deductionNotes || "",
        extra: c.deductionExtra || "",
      });
    });

    const ranking = [...map.values()].sort((a, b) => b.total - a.total);
    const totalAmount = Number(
      ranking.reduce((sum, item) => sum + item.total, 0).toFixed(2)
    );
    const totalCasesWithDeduction = history.length;

    history.sort((a, b) => String(b.eventDate || "").localeCompare(String(a.eventDate || "")));

    return { ranking, history, totalAmount, totalCasesWithDeduction };
  }

  // ==================== CONTAS — NOTA FISCAL SIMPLIFICADA OC ====================
  function parsePaymentConditionDays(condStr) {
    const cleaned = String(condStr ?? "").trim();
    if (!cleaned) return [];
    return cleaned
      .split("/")
      .map((part) => part.trim())
      .filter((part) => part !== "")
      .map((part) => Number(part))
      .filter((n) => Number.isFinite(n) && n >= 0);
  }

  function generateOcInstallments(issueDate, totalValue, condStr) {
    const daysList = parsePaymentConditionDays(condStr);
    const count = Math.max(1, daysList.length || 1);
    const effectiveDays = daysList.length ? daysList : [0];
    const amounts = splitInstallmentsFirstWeighted(totalValue, count);

    return effectiveDays.map((daysOffset, idx) => {
      const dueDate = addDaysISO(issueDate, daysOffset);
      const inst = {
        id: uid(),
        number: idx + 1,
        amount: amounts[idx],
        dueDate,
        status: "A vencer",
        paidDate: "",
      };
      inst.status = computeOcInstallmentStatus(inst);
      return inst;
    });
  }

  function computeOcMetrics(notesList = db.contasOC, filterMonth = "", filterYear = "") {
    let totalNotesValue = 0;
    let totalPaid = 0;
    let totalToPay = 0;
    let totalAwaiting = 0;
    let totalOverdue = 0;
    let totalNotesCount = 0;
    let totalInstallmentsCount = 0;
    const byCompany = { Buzin: 0, Eldorado: 0 };
    const byCostCenter = { LBM: 0, Buzin: 0 };
    const upcomingList = [];

    const todayStr = today();

    notesList.forEach((note) => {
      const noteMatchesPeriod =
        (!filterMonth || (note.issueDate || "").slice(5, 7) === filterMonth) &&
        (!filterYear || (note.issueDate || "").slice(0, 4) === filterYear);

      if (noteMatchesPeriod) {
        totalNotesCount += 1;
        totalNotesValue = Number((totalNotesValue + parseMoney(note.totalValue)).toFixed(2));
        byCompany[note.company] = Number(
          ((byCompany[note.company] || 0) + parseMoney(note.totalValue)).toFixed(2)
        );
        byCostCenter[note.costCenter] = Number(
          ((byCostCenter[note.costCenter] || 0) + parseMoney(note.totalValue)).toFixed(2)
        );
      }

      (note.installments || []).forEach((inst) => {
        const effStatus = computeOcInstallmentStatus(inst);
        inst.status = effStatus;
        const instMatchesPeriod =
          (!filterMonth || (inst.dueDate || "").slice(5, 7) === filterMonth) &&
          (!filterYear || (inst.dueDate || "").slice(0, 4) === filterYear);

        if (!instMatchesPeriod) return;

        totalInstallmentsCount += 1;
        const val = parseMoney(inst.amount);

        if (effStatus === "Paga") {
          totalPaid = Number((totalPaid + val).toFixed(2));
        } else {
          totalToPay = Number((totalToPay + val).toFixed(2));
          if (effStatus === "Aguardando confirmação") {
            totalAwaiting = Number((totalAwaiting + val).toFixed(2));
          }
          if (effStatus === "Vencida") {
            totalOverdue = Number((totalOverdue + val).toFixed(2));
          }

          const daysLeft = diffDaysISO(inst.dueDate, todayStr);
          if (daysLeft !== null && daysLeft <= 7) {
            upcomingList.push({
              noteId: note.id,
              noteNumber: note.noteNumber,
              supplier: note.supplier,
              company: note.company,
              costCenter: note.costCenter,
              installmentNumber: inst.number,
              installmentTotal: note.installments.length,
              amount: val,
              dueDate: inst.dueDate,
              daysLeft,
              status: effStatus,
            });
          }
        }
      });
    });

    upcomingList.sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));

    return {
      totalNotesCount,
      totalInstallmentsCount,
      totalNotesValue,
      totalPaid,
      totalToPay,
      totalAwaiting,
      totalOverdue,
      byCompany,
      byCostCenter,
      upcomingList,
    };
  }

  function checkOcThreeDayAlerts() {
    const todayStr = today();
    const newAlerts = [];

    db.contasOC.forEach((note) => {
      (note.installments || []).forEach((inst) => {
        const status = computeOcInstallmentStatus(inst);
        if (status === "Paga" || !inst.dueDate) return;
        const daysLeft = diffDaysISO(inst.dueDate, todayStr);
        if (daysLeft === 3) {
          const alertKey = `${note.id}_${inst.id}_${inst.dueDate}`;
          const alreadyLogged = db.ocAlertsLog.some((a) => a.alertKey === alertKey);
          if (!alreadyLogged) {
            const alertItem = {
              id: uid(),
              alertKey,
              triggeredDate: todayStr,
              triggeredAt: new Date().toISOString(),
              noteId: note.id,
              noteNumber: note.noteNumber,
              supplier: note.supplier,
              company: note.company,
              costCenter: note.costCenter,
              installmentLabel: `${inst.number}/${note.installments.length}`,
              amount: parseMoney(inst.amount),
              dueDate: inst.dueDate,
              daysLeft: 3,
              recipients: [
                "chaiane.gerevini@buzintransportes.com.br",
                "valdenir.freitas@buzintransportes.com.br",
              ],
              subject: "ALERTA – PAGAMENTO PRÓXIMO DO VENCIMENTO",
            };
            db.ocAlertsLog.unshift(alertItem);
            newAlerts.push(alertItem);
          }
        }
      });
    });

    if (newAlerts.length) {
      saveDB();
    }

    const activeThreeDayAlerts = [];
    db.contasOC.forEach((note) => {
      (note.installments || []).forEach((inst) => {
        const status = computeOcInstallmentStatus(inst);
        if (status === "Paga" || !inst.dueDate) return;
        const daysLeft = diffDaysISO(inst.dueDate, todayStr);
        if (daysLeft === 3) {
          activeThreeDayAlerts.push({
            noteNumber: note.noteNumber,
            supplier: note.supplier,
            company: note.company,
            costCenter: note.costCenter,
            installmentLabel: `${inst.number}/${note.installments.length}`,
            amount: parseMoney(inst.amount),
            dueDate: inst.dueDate,
            daysLeft: 3,
          });
        }
      });
    });

    const badge = $("#navOcAlertCount");
    if (badge) {
      badge.textContent = activeThreeDayAlerts.length;
      badge.classList.toggle("hidden", activeThreeDayAlerts.length === 0);
    }

    const alertHtml = activeThreeDayAlerts.length
      ? `<div>
          <strong>⚠️ ALERTA DE VENCIMENTO (3 DIAS) — ${activeThreeDayAlerts.length} parcela(s) vencem em ${date(addDaysISO(todayStr, 3))}</strong>
          <small>${activeThreeDayAlerts
            .map(
              (a) =>
                `NF ${esc(a.noteNumber)} (${esc(a.supplier)}) · Parcela ${esc(a.installmentLabel)} · ${money(a.amount)} · Venc.: ${date(a.dueDate)}`
            )
            .join(" | ")}</small>
        </div>
        <div style="display:flex;gap:8px">
          <button type="button" class="outline-btn" data-view-link="contasoc">Ver Contas OC</button>
          <button type="button" class="outline-btn" data-action="viewOcAlertHistory">Modelo e-mail / Histórico</button>
        </div>`
      : "";

    ["#dashboardOcAlertBanner", "#ocPageAlertBanner"].forEach((sel) => {
      const el = $(sel);
      if (!el) return;
      el.innerHTML = alertHtml;
      el.classList.toggle("hidden", !activeThreeDayAlerts.length);
    });

    if ($("#ocAlertHistoryCount")) {
      $("#ocAlertHistoryCount").textContent = db.ocAlertsLog.length;
    }
  }

  function renderAll() {
    populateYearSelects();
    checkOcThreeDayAlerts();
    renderDashboard();
    if ($("#navCount")) $("#navCount").textContent = db.cases.length;
  }

  function stat(label, value, icon, foot = "") {
    return `<div class="stat-card"><div class="stat-top"><span class="stat-label">${label}</span><span class="stat-icon">${icon}</span></div><div class="stat-value">${value}</div><div class="stat-foot">${foot}</div></div>`;
  }

  function renderDashboard() {
    const dMonth = $("#dashboardMonthFilter")?.value || "";
    const dYear = $("#dashboardYearFilter")?.value || "";
    const currentMonth = today().slice(0, 7);

    const cases = db.cases.filter(
      (c) =>
        (!dMonth || (c.eventDate || "").slice(5, 7) === dMonth) &&
        (!dYear || (c.eventDate || "").slice(0, 4) === dYear)
    );

    const inProgress = cases.filter((c) => c.status !== "Finalizado").length;
    const finished = cases.filter((c) => c.status === "Finalizado").length;
    const broker = cases.filter((c) =>
      ["Com a corretora", "Aguardando docs"].includes(c.status)
    ).length;
    const third = cases.filter((c) => c.hasThird === "Sim").length;

    const dedSummary = computeDriverDeductionsSummary(cases);
    const ocMetrics = computeOcMetrics(db.contasOC, dMonth, dYear);

    const filteredPolicies = db.policies.filter(
      (p) =>
        (!dMonth || (p.startDate || "").slice(5, 7) === dMonth) &&
        (!dYear || (p.startDate || "").slice(0, 4) === dYear)
    );
    const totalInsurancePeriod = filteredPolicies.reduce(
      (s, p) => s + parseMoney(p.value),
      0
    );

    $("#dashboardStats").innerHTML =
      stat("Total de sinistros", cases.length, "▤", "No período selecionado") +
      stat(
        "Sinistros do mês atual",
        db.cases.filter((c) => (c.eventDate || "").startsWith(currentMonth)).length,
        "◷",
        "Pela data da ocorrência"
      ) +
      stat("Em andamento", inProgress, "↗", "Processos não finalizados") +
      stat("Finalizados", finished, "✓", "Processos encerrados") +
      stat("Com corretora / docs", broker, "⇄", "Aguardando retorno") +
      stat("Com terceiros", third, "♧", "Eventos com terceiros") +
      stat(
        "Total descontado motoristas",
        money(dedSummary.totalAmount),
        "＄",
        `${dedSummary.totalCasesWithDeduction} processo(s) com desconto`
      ) +
      stat(
        "Seguros e apólices",
        money(totalInsurancePeriod),
        "▣",
        `${filteredPolicies.length} apólice(s) no período`
      );

    $("#dashboardFinancialSummary").innerHTML = `<div class="panel insurance-dashboard-panel">
      <div class="panel-head">
        <div>
          <h3>Resumo Financeiro — Descontos e Contas OC</h3>
          <p class="muted">Valores integrados respeitando o filtro de período</p>
        </div>
        <button class="outline-btn" data-view-link="contasoc">Gerenciar Contas OC</button>
      </div>
      <div class="insurance-dashboard-years">
        <div class="insurance-year-item"><span>Descontos de motoristas</span><strong>${money(dedSummary.totalAmount)}</strong></div>
        <div class="insurance-year-item"><span>Contas OC a pagar</span><strong>${money(ocMetrics.totalToPay)}</strong></div>
        <div class="insurance-year-item"><span>Contas OC pagas</span><strong>${money(ocMetrics.totalPaid)}</strong></div>
        <div class="insurance-year-item"><span>Aguardando confirmação</span><strong>${money(ocMetrics.totalAwaiting)}</strong></div>
        <div class="insurance-year-item"><span>Contas OC vencidas</span><strong style="color:var(--red)">${money(ocMetrics.totalOverdue)}</strong></div>
        <div class="insurance-year-item"><span>Próximos vencimentos (7d)</span><strong>${ocMetrics.upcomingList.length} parcela(s)</strong></div>
      </div>
    </div>`;

    const insuranceByYear = db.policies.reduce((acc, policy) => {
      const year = (policy.startDate || "").slice(0, 4) || "Sem ano";
      acc[year] = (acc[year] || 0) + parseMoney(policy.value);
      return acc;
    }, {});
    const insuranceYears = Object.keys(insuranceByYear)
      .filter((y) => y !== "Sem ano")
      .sort((a, b) => b.localeCompare(a));
    if (insuranceByYear["Sem ano"] !== undefined) insuranceYears.push("Sem ano");

    $("#dashboardInsuranceAnnual").innerHTML = `<div class="panel insurance-dashboard-panel"><div class="panel-head"><div><h3>Gastos com seguros e apólices por ano</h3><p class="muted">Total das apólices agrupado pelo ano de início da vigência</p></div><button class="outline-btn" data-view-link="apolices">Ver seguros</button></div><div class="insurance-dashboard-years">${
      insuranceYears.length
        ? insuranceYears
            .map(
              (year) =>
                `<div class="insurance-year-item"><span>${esc(year)}</span><strong>${money(insuranceByYear[year])}</strong></div>`
            )
            .join("")
        : '<span class="muted">Nenhum seguro cadastrado.</span>'
    }</div></div>`;

    $("#natureChart").innerHTML = legendChart(
      countBy(cases, (c) => c.nature || "Não informado")
    );
    $("#statusChart").innerHTML = legendChart(
      countBy(cases, (c) => c.status || "Em andamento")
    );

    const months = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date();
      d.setDate(1);
      d.setMonth(d.getMonth() - i);
      const key = d.toISOString().slice(0, 7);
      months.push({
        label: d.toLocaleDateString("pt-BR", { month: "short" }),
        value: db.cases.filter((c) => (c.eventDate || "").startsWith(key)).length,
      });
    }
    $("#monthChart").innerHTML = barChart(months);

    $("#locationChart").innerHTML = legendChart(
      countBy(
        cases,
        (c) =>
          [c.city, c.state].filter(Boolean).join("/") ||
          (c.location || "").trim() ||
          "Não informado"
      )
    );

    const repeatedDrivers = Object.entries(
      countBy(
        cases.filter((c) => displayDriverName(c.driver)),
        (c) => displayDriverName(c.driver)
      )
    )
      .filter(([, total]) => total > 1)
      .map(([name, total]) => ({ name, total }))
      .sort((a, b) => b.total - a.total);

    $("#dashboardRepeatDrivers").innerHTML = repeatedDrivers.length
      ? repeatedDrivers
          .map((d) => `<tr><td>${esc(d.name)}</td><td>${d.total}</td></tr>`)
          .join("")
      : '<tr><td colspan="2" class="empty-note">Nenhum motorista reincidente identificado.</td></tr>';

    ($("#dashboardDriverDeductions") || {}).innerHTML = dedSummary.ranking.length
      ? dedSummary.ranking
          .slice(0, 6)
          .map(
            (r) =>
              `<tr><td>${esc(r.driver)}</td><td>${r.count}</td><td><strong>${money(r.total)}</strong></td></tr>`
          )
          .join("")
      : '<tr><td colspan="3" class="empty-note">Nenhum desconto registrado no período.</td></tr>';

    $("#dashboardUpcomingOc").innerHTML = ocMetrics.upcomingList.length
      ? ocMetrics.upcomingList
          .slice(0, 5)
          .map(
            (u) =>
              `<div class="activity-item"><span class="activity-dot" style="background:${
                u.daysLeft < 0 ? "var(--red)" : u.daysLeft <= 3 ? "var(--orange)" : "var(--blue)"
              }"></span><div><strong>NF ${esc(u.noteNumber)} · ${esc(u.supplier)} (Parc. ${u.installmentNumber}/${u.installmentTotal})</strong><small>${money(u.amount)} · Venc.: ${date(u.dueDate)} (${
                u.daysLeft < 0
                  ? `Vencida há ${Math.abs(u.daysLeft)} dia(s)`
                  : u.daysLeft === 0
                    ? "Vence hoje"
                    : `Faltam ${u.daysLeft} dia(s)`
              })</small></div></div>`
          )
          .join("")
      : '<div class="empty-note">Nenhuma parcela OC vencendo nos próximos 7 dias.</div>';

    const recent = db.activities.slice(0, 5);
    $("#recentActivities").innerHTML = recent.length
      ? recent
          .map(
            (a) =>
              `<div class="activity-item"><span class="activity-dot"></span><div><strong>${esc(a.type)}</strong><small>${esc(a.detail)} · ${new Date(a.at).toLocaleString("pt-BR")}</small></div></div>`
          )
          .join("")
      : '<div class="empty-note">As atividades aparecerão aqui conforme os registros forem movimentados.</div>';

    $("#demoBanner")?.classList.toggle("hidden", !!db.settings.demoDismissed);
  }

  function countBy(arr, fn) {
    return arr.reduce((o, x) => {
      const k = fn(x);
      o[k] = (o[k] || 0) + 1;
      return o;
    }, {});
  }

  function legendChart(obj) {
    const entries = Object.entries(obj).sort((a, b) => b[1] - a[1]);
    if (!entries.length) return '<div class="empty-note">Sem dados para exibir.</div>';
    const total = entries.reduce((s, e) => s + e[1], 0);
    return `<div class="legend-list">${entries
      .slice(0, 7)
      .map(
        ([k, v], i) =>
          `<div class="legend-row"><span class="legend-dot" style="opacity:${1 - i * 0.09}"></span><span>${esc(k)}</span><strong>${v} <small style="color:var(--muted);font-weight:400">(${Math.round((v / total) * 100)}%)</small></strong></div>`
      )
      .join("")}</div>`;
  }

  function barChart(items) {
    if (!items.some((x) => x.value)) return '<div class="empty-note">Sem dados para o período.</div>';
    const max = Math.max(1, ...items.map((x) => x.value));
    return `<div class="bar-chart">${items
      .map(
        (x) =>
          `<div class="bar-col"><em>${x.value}</em><div class="bar" style="height:${Math.max(2, (x.value / max) * 82)}%"></div><small>${esc(x.label)}</small></div>`
      )
      .join("")}</div>`;
  }

  function statusClass(s) {
    return s === "Finalizado" || s === "Pago" || s === "Paga" || s === "Aprovado"
      ? "green"
      : [
            "Jurídico",
            "Aguardando docs",
            "Aguardando orçamento",
            "Com a corretora",
            "com a corretora",
            "Aguardando documentos",
            "Aguardando confirmação",
            "Em análise",
          ].includes(s)
        ? "orange"
        : s === "Em andamento" || s === "A vencer"
          ? ""
          : "red";
  }

  function formatCityState(c) {
    if (c.city || c.state) {
      return [c.city, c.state].filter(Boolean).join("/");
    }
    return c.location || "—";
  }

  function renderCases() {
    const q = ($("#caseSearch")?.value || $("#globalSearch")?.value || "").toLowerCase();
    const nat = ($("#natureFilter")?.value || "").toLowerCase();
    const mo = $("#monthFilter")?.value || "";
    const yr = $("#yearFilter")?.value || "";

    const rows = db.cases.filter((c) => {
      const third = (c.thirdParties || legacyThirdsSafe(c))
        .flatMap((t) => [t.name, t.plate, t.model, t.phone])
        .join(" ");
      const hay = [
        c.protocol,
        c.plate,
        c.trailer1,
        c.trailer2,
        c.trailer3,
        c.driver,
        c.client,
        c.fleet,
        c.cargo,
        c.nature,
        c.location,
        c.city,
        c.state,
        c.description,
        c.responsibility,
        c.status,
        third,
        c.insurer,
        c.insurerProtocol,
        c.flows?.broker?.insurer,
        c.flows?.broker?.number,
      ]
        .join(" ")
        .toLowerCase();

      return (
        hay.includes(q) &&
        (!nat || String(c.nature || "").toLowerCase().includes(nat)) &&
        (!mo || (c.eventDate || "").slice(5, 7) === mo) &&
        (!yr || (c.eventDate || "").slice(0, 4) === yr)
      );
    });

    lastCaseRows = rows;
    const hiddenStages = [];
    if ($("#hiddenStages")) $("#hiddenStages").innerHTML = "";

    const listMode = db.settings.caseView === "list";
    document
      .querySelectorAll("[data-case-view]")
      .forEach((b) =>
        b.classList.toggle("active", b.dataset.caseView === (listMode ? "list" : "cards"))
      );
    $("#caseGroups").classList.toggle("case-list-mode", listMode);

    $("#caseGroups").innerHTML = BOARD_STAGES
      .map((name) => {
        const items = rows
          .filter((c) => true)
          .sort((a, b) => {
            const da = a.eventDate || "9999-99-99";
            const dbb = b.eventDate || "9999-99-99";
            return da.localeCompare(dbb) || String(a.protocol || "").localeCompare(String(b.protocol || ""), "pt-BR", { numeric: true });
          });

        const content = listMode
          ? `<div class="case-list-wrap"><table class="case-list-table"><thead><tr><th>Nº do Processo</th><th>Motorista</th><th>Data da Ocorrência</th><th>Evento (Natureza)</th><th>Veículo / Local</th><th>Seguradora / Protocolo</th></tr></thead><tbody>${
              items
                .map((c) => {
                  const insProto = c.insurerProtocol || c.flows?.broker?.number || "";
                  const insName = c.insurer || c.flows?.broker?.insurer || "";
                  const ded = parseMoney(c.deductionAmount);
                  return `<tr data-edit-case="${esc(c.id)}">
                    <td><strong style="font-size:13px;color:var(--blue)">${esc(c.protocol || "—")}</strong></td>
                    <td><strong>${esc(c.driver || "Motorista não informado")}</strong></td>
                    <td><strong>${date(c.eventDate)}</strong>${c.eventTime ? `<small>${esc(c.eventTime)}</small>` : ""}</td>
                    <td><strong>${esc(c.nature || "Não informado")}</strong><small>${esc(c.responsibility || "Em análise")}</small></td>
                    <td>${esc(c.plate || "—")} · ${esc(c.fleet || "")}<small>${esc(formatCityState(c))}${ded > 0 ? ` · Desc.: ${money(ded)}` : ""}</small></td>
                    <td>${
                      insProto || insName
                        ? `${esc(insName || "Seguradora")}<small>${esc(insProto ? `Prot.: ${insProto}` : "—")}</small>`
                        : '<span class="muted">—</span>'
                    }</td>
                  </tr>`;
                })
                .join("") ||
              '<tr><td colspan="6" class="empty-note">Nenhum sinistro encontrado.</td></tr>'
            }</tbody></table></div>`
          : `<div class="workflow-cards">${
              items
                .map((c) => {
                  const thirds = c.hasThird === "Sim" ? c.thirdParties || legacyThirdsSafe(c) : [];
                  const insProto = c.insurerProtocol || c.flows?.broker?.number || "";
                  const insName = c.insurer || c.flows?.broker?.insurer || "";
                  const ded = parseMoney(c.deductionAmount);
                  return `<article class="workflow-card compact-card" data-edit-case="${esc(c.id)}">
                    <div class="workflow-card-top">
                      <div class="card-protocol-line">
                        
                        <div class="card-process-id">
                          <small class="card-field-label">PROCESSO</small>
                          <strong class="card-process-number">${esc(c.protocol || "—")}</strong>
                        </div>
                      </div>
                    </div>
                    <p class="card-driver-row"><strong class="card-driver-emphasis">${esc(c.driver || "Motorista não informado")}</strong></p>
                    <div class="card-event-meta">
                      <span><small class="card-field-label">Data:</small> <strong>${date(c.eventDate)}</strong></span>
                      <span><small class="card-field-label">Evento:</small> <strong>${esc(c.nature || "Não informado")}</strong></span>
                    </div>
                    ${
                      insProto || insName
                        ? `<span class="insurer-protocol-card">${esc(
                            [insName, insProto ? `Prot. Seg.: ${insProto}` : ""]
                              .filter(Boolean)
                              .join(" · ")
                          )}</span>`
                        : ""
                    }
                    <p class="muted">${esc(c.plate || "—")} · ${esc(c.fleet || "")} · ${esc(formatCityState(c))}</p><p class="muted">Responsabilidade: ${esc(c.responsibility || "Em análise")}</p>
                    ${ded > 0 ? `<p style="color:var(--blue);font-weight:700">Desconto motorista: ${money(ded)}</p>` : ""}
                    ${
                      thirds.length
                        ? `<div class="third-card-summary"><strong>Terceiro(s)</strong>${thirds
                            .map(
                              (t) =>
                                `<p>${esc([t.name, t.model, t.plate].filter(Boolean).join(" · ") || "Dados não informados")}</p>`
                            )
                            .join("")}</div>`
                        : ""
                    }
${
                      c.status === "Com a corretora"
                        ? `<label class="quick-status" onclick="event.stopPropagation()">Corretora
                            <select data-broker-track-case="${esc(c.id)}">
                              <option value="">Selecione...</option>
                              <option value="Resguardo" ${c.brokerTrack === "Resguardo" ? "selected" : ""}>Resguardo</option>
                              <option value="Atendimento ao terceiro" ${c.brokerTrack === "Atendimento ao terceiro" ? "selected" : ""}>Atendimento ao terceiro</option>
                            </select>
                          </label>`
                        : ""
                    }
                    <small class="review-indicator ${
                      c.nextReviewDate && c.nextReviewDate < today() && c.status !== "Finalizado"
                        ? "review-overdue"
                        : ""
                    }">${
                    c.nextReviewDate
                      ? c.nextReviewDate < today() && c.status !== "Finalizado"
                        ? `REVISÃO ATRASADA · ${date(c.nextReviewDate)}`
                        : `Revisão: ${date(c.nextReviewDate)}`
                      : "Revisão não agendada"
                  }</small>
                  </article>`;
                })
                .join("") ||
              '<div class="board-empty">Nenhum sinistro encontrado.</div>'
            }</div>`;

        return `<section class="workflow-group" data-board-group="${esc(name)}"><div class="workflow-heading"><h3>Todos os sinistros</h3><span>${items.length} processo(s) · do mais antigo ao mais novo</span></div>${content}</section>`;
      })
      .join("");

    if ($("#caseCount")) $("#caseCount").textContent = `${rows.length} de ${db.cases.length} registros`;
    $("#casesEmpty")?.classList.toggle("hidden", rows.length > 0);
  }

  function flowPanel(c) {
    const f = { broker: {}, legal: {}, negotiations: [], internal: {}, ...(c.flows || {}) };
    f.broker ||= {};
    f.legal ||= {};
    f.internal ||= {};
    f.negotiations ||= [];
    const line = (label, value) => `<div><small>${label}</small><strong>${esc(value || "—")}</strong></div>`;
    const negotiationHtml =
      (f.negotiations || [])
        .map(
          (n, i) =>
            `<div class="workflow-record"><strong>Negociação ${i + 1} · ${esc(n.thirdName || "Terceiro")}</strong><p>${esc(n.status || "Em andamento")} · Solicitado ${esc(n.requested || "—")} · Acordado ${esc(n.agreed || "—")}</p><small>${esc(n.notes || "")}</small></div>`
        )
        .join("") || '<p class="muted">Nenhuma negociação registrada.</p>';
    return `<div class="panel detail-card workflow-detail"><div class="panel-head"><h3>Fluxos independentes e Seguradora</h3><span class="muted">Seguradora e protocolo sincronizados automaticamente</span></div><div class="workflow-detail-grid"><section><h4>Seguradora / Corretora</h4><div class="detail-kv">${line("Seguradora", c.insurer || f.broker.insurer)}${line("Protocolo da seguradora", c.insurerProtocol || f.broker.number)}${line("Status", f.broker.status)}${line("Documentos pendentes", f.broker.pendingDocs)}</div><button class="outline-btn" data-action="editBrokerFlow">Editar seguradora / protocolo</button></section><section><h4>Jurídico</h4><div class="detail-kv">${line("Responsável", f.legal.responsible)}${line("Processo", f.legal.number)}${line("Situação", f.legal.status)}${line("Próximas providências", f.legal.nextSteps)}</div><button class="outline-btn" data-action="editLegalFlow">Atualizar jurídico</button></section><section><h4>Negociação com terceiros</h4>${negotiationHtml}<button class="outline-btn" data-action="addNegotiation">Adicionar negociação</button></section></div></div>`;
  }

  function showDetail(id) {
    const c = getCase(id);
    if (!c) return;
    currentId = id;
    const insurerProtocol = c.insurerProtocol || c.flows?.broker?.number || "";
    const insurerName = c.insurer || c.flows?.broker?.insurer || "";
    $("#detailTitle").innerHTML = `Sinistro ${esc(c.protocol)}${
      insurerProtocol
        ? ` <span class="insurer-protocol-title">· PROTOCOLO SEGURADORA${insurerName ? ` (${esc(insurerName)})` : ""}: ${esc(insurerProtocol)}</span>`
        : insurerName
          ? ` <span class="insurer-protocol-title">· SEGURADORA: ${esc(insurerName)}</span>`
          : ""
    }`;
    $("#detailSubtitle").textContent = `${c.nature || "Evento"} · ${date(c.eventDate)} · ${c.plate || "Sem placa"} · ${formatCityState(c)}`;

    const kv = (label, val) => `<div><small>${label}</small><strong>${esc(val || "—")}</strong></div>`;
    const ded = parseMoney(c.deductionAmount);

    $("#detailContent").innerHTML = `<div class="detail-grid"><div class="panel detail-card"><h3>Dados principais</h3><div class="detail-kv">${kv("Processo", c.protocol)}${kv("Seguradora", insurerName)}${kv("Protocolo da seguradora", insurerProtocol)}${kv("Motorista", c.driver)}${kv("Placa cavalo", c.plate)}${kv("Carretas", [c.trailer1, c.trailer2, c.trailer3].filter(Boolean).join(" / "))}${kv("Frota", c.fleet)}${kv("Carregado", c.loaded)}${kv("Valor descontado do motorista", ded > 0 ? money(ded) : "R$ 0,00")}${kv("Cliente", c.client)}${kv("Carga", c.cargo)}${kv("Data e hora", date(c.eventDate) + " " + (c.eventTime || ""))}${kv("Local completo", [c.location, c.city, c.state].filter(Boolean).join(" · "))}${kv("Coordenadas", c.coordinates || [c.latitude, c.longitude].filter(Boolean).join(", "))}${kv("Número do BO", c.occurrenceNumber)}${kv("Responsabilidade", c.responsibility)}${kv("Documentos na pasta", c.folderDocsAdded)}</div><div class="detail-actions"><button class="primary-btn" data-action="editCurrent">Editar cadastro</button><button class="outline-btn" data-action="whatsapp">Gerar WhatsApp</button><button class="outline-btn" data-action="folder">Ver estrutura de pastas</button><button class="danger-btn" data-action="deleteCurrent">Excluir sinistro</button></div></div><div class="panel detail-card"><h3>Descrição do evento</h3><p class="muted" style="line-height:1.7">${esc(c.description || "Sem descrição informada.")}</p><h3 style="margin-top:20px">Acompanhamento</h3><div class="activity-timeline">${
      db.activities
        .filter((a) => a.caseId === id)
        .map(
          (a) =>
            `<div class="timeline-entry"><strong>${esc(a.type)}</strong><small>${esc(a.detail)} · ${new Date(a.at).toLocaleString("pt-BR")}${a.responsible ? " · Responsável: " + esc(a.responsible) : ""}</small></div>`
        )
        .join("") || '<small class="muted">Sem movimentações.</small>'
    }</div></div></div>${flowPanel(c)}<div class="panel detail-card" style="margin-top:15px"><h3>Nome da pasta</h3><div class="copy-box">${esc(c.folderName || folderNameFor(c))}</div><div class="detail-actions"><button class="outline-btn" data-action="copyFolder">Copiar nome da pasta</button><button class="outline-btn" data-action="recordMovement">Registrar movimentação</button></div><h3 style="margin-top:18px">Terceiros envolvidos</h3><div class="third-detail-list">${
      (c.thirdParties || legacyThirdsSafe(c))
        .map(
          (t, i) =>
            `<div class="workflow-record"><strong>Terceiro ${i + 1}: ${esc(t.name || "Não informado")}</strong><p>${esc([t.document, t.phone, t.plate, t.model, t.vehicleType].filter(Boolean).join(" · "))}</p><small>Orçamento: ${esc(t.budget ? money(t.budget) : "—")} · Avarias: ${esc(t.damage || "—")}</small></div>`
        )
        .join("") || '<p class="muted">Sem terceiros cadastrados.</p>'
    }</div></div>`;

    setView("detail");
  }

  function thirdPartySummary(c) {
    const parties = Array.isArray(c.thirdParties) ? c.thirdParties : legacyThirdsSafe(c);
    if (!Array.isArray(parties) || !parties.length) return [];
    return parties.map(
      (t) => [t.name, t.phone, t.model || t.vehicleType].filter(Boolean).join(" - ") || "Não informado"
    );
  }

  function whatsappText(c) {
    const parties = thirdPartySummary(c);
    const lines = [
      "INFORMATIVO - SINISTRO",
      "",
      `➡️  ${String(c.nature || "NÃO INFORMADA").toLocaleUpperCase("pt-BR")}`,
      `➡️ FROTA - ${c.fleet || ""}`,
      `➡️ PLACA CAVALO - ${c.plate || ""}`,
      `➡️ MOTORISTA – ${c.driver || ""}`,
      `➡️ DATA – ${date(c.eventDate)}${c.eventTime ? " " + c.eventTime : ""}`,
      `➡️ LOCAL – ${c.location || [c.city, c.state].filter(Boolean).join("/")}`,
      `➡️ CARGA – ${c.cargo || ""}`,
      `➡️ CLIENTE – ${c.client || ""}`,
      `➡️ DESCRIÇÃO – ${c.description || ""}`,
    ];
    parties.forEach((party, i) =>
      lines.push(`➡️ TERCEIRO${parties.length > 1 ? ` ${i + 1}` : ""} – ${party}`)
    );
    return lines.join("\n");
  }

  function updateCommunicationPreview() {
    const form = $("#caseForm");
    if (!form) return;
    const w = $("#whatsappPreview");
    try {
      const d = formData();
      d.protocol = d.protocol || "[PROTOCOLO]";
      if (w) w.value = whatsappText(d);
      const folder = $("#folderNamePreview");
      if (folder) folder.value = folderNameFor(d);
    } catch (error) {
      if (w) w.value = "Não foi possível gerar a prévia. Confira os dados do cadastro.";
    }
  }

  function openModal(title, body) {
    $("#modalTitle").textContent = title;
    $("#modalBody").innerHTML = body;
    $("#modalBackdrop").classList.remove("hidden");
  }

  function closeModal() {
    $("#modalBackdrop").classList.add("hidden");
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const t = document.createElement("textarea");
        t.value = text;
        t.setAttribute("readonly", "");
        t.style.position = "fixed";
        t.style.opacity = "0";
        document.body.appendChild(t);
        t.focus();
        t.select();
        document.execCommand("copy");
        t.remove();
      }
      notify("Texto copiado para a área de transferência.");
    } catch (e) {
      notify("Não foi possível copiar automaticamente. Selecione o texto e use Ctrl+C.");
    }
  }

  // ==================== JURÍDICO ====================
  function renderLegal() {
    const rows = db.cases.filter(
      (c) =>
        c.flows?.legal?.status ||
        ((c.responsibility === "Culpa do terceiro" ||
          c.responsibility === "Responsabilidade do terceiro") &&
          c.hasThird === "Sim")
    );
    const sel = $("#legalCase");
    if (!sel) return;
    const old = sel.value;
    sel.innerHTML =
      rows
        .map((c) => `<option value="${c.id}">${esc(c.protocol)} · ${esc(c.plate || "")}</option>`)
        .join("") || '<option value="">Nenhum processo jurídico</option>';
    if (rows.some((c) => c.id === old)) sel.value = old;
    const current = rows.find((c) => c.id === sel.value);
    $$("[data-legaldoc]").forEach(
      (x) => (x.checked = !!current?.legalDocs?.[x.dataset.legaldoc])
    );
    $("#legalTable").innerHTML =
      rows
        .map(
          (c) =>
            `<tr><td>${esc(c.protocol)}</td><td>${esc(c.thirdName || "—")}</td><td>${esc(c.thirdPlate || "—")}</td><td>${money(c.thirdBudget)}</td><td><span class="status orange">${esc(c.status)}</span></td><td><button class="row-action" data-edit-case="${c.id}">Editar →</button></td></tr>`
        )
        .join("") ||
      '<tr><td colspan="6" class="empty-note">Nenhum processo jurídico identificado.</td></tr>';
  }

  // ==================== SEGUROS E APÓLICES ====================
  function renderPolicies() {
    const now = today();
    const annualTotals = db.policies.reduce((acc, policy) => {
      const year = (policy.startDate || "").slice(0, 4) || "Sem ano";
      acc[year] = (acc[year] || 0) + parseMoney(policy.value);
      return acc;
    }, {});
    const years = Object.keys(annualTotals)
      .filter((y) => y !== "Sem ano")
      .sort((a, b) => b.localeCompare(a));
    if (annualTotals["Sem ano"] !== undefined) years.push("Sem ano");

    const totalPoliciesValue = db.policies.reduce((s, p) => s + parseMoney(p.value), 0);
    const totalPaid2026 = db.policies.reduce((s, p) => s + parseMoney(p.paid2026), 0);
    const expiringCount = db.policies.filter((p) => {
      if (p.renewed || !p.endDate) return false;
      const d = diffDaysISO(p.endDate, now);
      return d !== null && d >= 0 && d <= 60;
    }).length;
    const expiredCount = db.policies.filter((p) => {
      if (p.renewed || !p.endDate) return false;
      const d = diffDaysISO(p.endDate, now);
      return d !== null && d < 0;
    }).length;

    if ($("#policyIndicators")) {
      $("#policyIndicators").innerHTML =
        stat("Total de apólices", db.policies.length, "▣", "Apólices cadastradas") +
        stat("Gasto anual total", money(totalPoliciesValue), "＄", "Soma dos valores anuais") +
        stat("Total Pago 2026", money(totalPaid2026), "✓", "Valores informados em Pago 2026") +
        stat(
          "Alertas de vigência",
          `${expiringCount} próx. / ${expiredCount} venc.`,
          "◷",
          "Amarelo: ≤60d · Vermelho: vencida"
        );
    }

    $("#policyAnnualSummary").innerHTML = "";

    if ($("#policyBreakdownSummary")) {
      $("#policyBreakdownSummary").innerHTML = "";
    }

    $("#policyList").innerHTML =
      db.policies
        .map((p) => {
          const days = p.endDate ? diffDaysISO(p.endDate, now) : null;
          const renewed = !!p.renewed;
          const status = renewed
            ? "Renovada"
            : days === null
              ? "Sem vigência"
              : days < 0
                ? "Vencida"
                : days <= 60
                  ? "Próxima do vencimento"
                  : "Vigente";
          const tone = renewed
            ? "green"
            : days === null
              ? ""
              : days < 0
                ? "red"
                : days <= 60
                  ? "yellow"
                  : "green";

          const installments = Math.max(1, Number(p.installments) || 1);
          const breakdown = installmentBreakdown(parseMoney(p.value), installments);
          const installmentText =
            installments === 1
              ? `1x de ${money(breakdown.first)}`
              : `${installments}x (1ª de ${money(breakdown.first)} / demais ${money(breakdown.regular)})`;

          const titleText = [p.insurer, p.type || p.insuranceName].filter(Boolean).join(" + ") || "Apólice";

          return `<div class="panel policy-card ${
            renewed
              ? "policy-renewed"
              : tone === "red"
                ? "policy-expired"
                : tone === "yellow"
                  ? "policy-expiring"
                  : ""
          }">
            <div class="policy-card-top">
              <div class="panel-head">
                <h3>${esc(titleText)}</h3>
                <span class="status ${tone === "yellow" ? "orange" : tone}">${status}</span>
              </div>
              <details class="policy-menu">
                <summary aria-label="Mais opções" title="Mais opções">⋮</summary>
                <div class="policy-menu-popover">
                  <button type="button" class="policy-delete-option" data-delete-policy="${p.id}">
                    <span aria-hidden="true">⌫</span> Excluir apólice
                  </button>
                </div>
              </details>
            </div>
            <div class="policy-card-info-grid">
              <div><small>VIGÊNCIA</small><strong>${esc(p.vigencia || `${date(p.startDate)} a ${date(p.endDate)}`)}</strong></div>
              <div><small>VALOR ANUAL</small><strong>${money(parseMoney(p.value))}</strong></div>
              <div><small>PARCELAMENTO</small><strong>${esc(p.installmentPlan || installmentText)}</strong></div>
              <div><small>PAGO EM 2026</small><strong>${money(parseMoney(p.paid2026))}</strong></div>
            </div>
            <p><strong>Segurado:</strong> ${esc(p.insured || "—")} · <strong>Apólice:</strong> ${esc(p.number || "Não informado")}</p>
            <p><strong>Corretor:</strong> ${esc(p.brokerName || "—")} · <strong>Responsável:</strong> ${esc(p.responsible || "—")}</p>
            ${p.notes ? `<p class="policy-card-notes"><strong>Observação:</strong> ${esc(p.notes)}</p>` : ""}
            ${
              renewed
                ? `<p style="color:var(--green);font-weight:700">✓ Apólice renovada${p.renewalAmount ? ` · Valor renovação: ${money(p.renewalAmount)}` : ""}${p.renewalDate ? ` em ${date(p.renewalDate)}` : ""}</p>`
                : days !== null
                  ? `<p>${days >= 0 ? `Vence em ${days} dia(s)` : `Vencida há ${Math.abs(days)} dia(s)`}</p>`
                  : ""
            }
            <div class="policy-card-actions" style="gap:8px;flex-wrap:wrap">
              <button type="button" class="outline-btn" data-view-link="contasoc" title="Abrir Contas">↗ Ir para Contas</button>
              <button type="button" class="outline-btn" data-edit-policy="${p.id}">Editar seguro/apólice</button>
              ${
                !renewed
                  ? `<button type="button" class="outline-btn" data-renew-policy="${p.id}">Marcar renovada</button>`
                  : ""
              }
            </div>
          </div>`;
        })
        .join("") || '<div class="panel empty-note">Nenhuma apólice cadastrada.</div>';
  }

  function policyFields(p = {}) {
    const installments = Math.max(1, Number(p.installments) || 1);
    const breakdown = installmentBreakdown(parseMoney(p.value), installments);
    return `<div class="modal-body-grid">
      <label>Mês de referência
        <select name="referenceMonth">
          <option value="">Selecione...</option>
          ${[
            ["01", "Janeiro"],
            ["02", "Fevereiro"],
            ["03", "Março"],
            ["04", "Abril"],
            ["05", "Maio"],
            ["06", "Junho"],
            ["07", "Julho"],
            ["08", "Agosto"],
            ["09", "Setembro"],
            ["10", "Outubro"],
            ["11", "Novembro"],
            ["12", "Dezembro"],
          ]
            .map(
              ([val, lbl]) =>
                `<option value="${val}" ${p.referenceMonth === val ? "selected" : ""}>${lbl}</option>`
            )
            .join("")}
        </select>
      </label>
      <label>Tipo *<input name="type" required value="${esc(p.type || "")}" placeholder="Ex.: Frota / RCTR-C / RC-V"></label>
      <label>Seguro<input name="insuranceName" value="${esc(p.insuranceName || p.type || "")}" placeholder="Descrição do seguro"></label>
      <label>Seguradora *<input name="insurer" required value="${esc(p.insurer || "")}"></label>
      <label>Corretor<input name="brokerName" value="${esc(p.brokerName || "")}" placeholder="Nome da corretora / corretor"></label>
      <label>Segurado<input name="insured" value="${esc(p.insured || "")}" placeholder="Empresa / segurado"></label>
      <label>Número da apólice<input name="number" value="${esc(p.number || "")}" placeholder="Opcional"></label>
      <label>Responsável<input name="responsible" value="${esc(p.responsible || "")}" placeholder="Responsável interno"></label>
      <label>Valor anual (R$) *<input name="value" inputmode="decimal" required value="${esc(p.value ? money(parseMoney(p.value)) : "")}" placeholder="R$ 0,00"></label>
      <label>Quantidade de parcelas<input name="installments" type="number" min="1" step="1" value="${installments}"></label>
      <label>Parcelamento (descrição)<input name="installmentPlan" value="${esc(p.installmentPlan || "")}" placeholder="Ex.: 1+5x sem juros / Boleto mensal"></label>
      <label>Parcelas calculadas<output id="policyInstallmentPreview">${
        installments === 1
          ? money(breakdown.first)
          : `${installments}x (1ª ${money(breakdown.first)} / demais ${money(breakdown.regular)})`
      }</output></label>
      <label>Pago 2026 (R$)<input name="paid2026" inputmode="decimal" value="${esc(p.paid2026 ? money(parseMoney(p.paid2026)) : "")}" placeholder="R$ 0,00"></label>
      <label>Status de renovação
        <select name="renewed">
          <option value="false" ${!p.renewed ? "selected" : ""}>Não renovada / Ativa</option>
          <option value="true" ${p.renewed ? "selected" : ""}>Renovada</option>
        </select>
      </label>
      <label class="span-2">Vigência completa (cole o período ou informe)<input name="vigenciaText" type="text" placeholder="Ex.: 01/01/2026 a 31/12/2026" value="${esc(
        p.vigencia ||
          (p.startDate && p.endDate
            ? `${p.startDate.slice(8, 10)}/${p.startDate.slice(5, 7)}/${p.startDate.slice(0, 4)} a ${p.endDate.slice(8, 10)}/${p.endDate.slice(5, 7)}/${p.endDate.slice(0, 4)}`
            : "")
      )}"><small>Ao colar duas datas (dd/mm/aaaa a dd/mm/aaaa), início e fim são preenchidos automaticamente.</small></label>
      <label>Início da vigência<input name="startDate" type="date" value="${esc(p.startDate || "")}"></label>
      <label>Fim da vigência<input name="endDate" type="date" required value="${esc(p.endDate || "")}"></label>
      <label class="span-2">Observação<textarea name="notes">${esc(p.notes || "")}</textarea></label>
    </div>`;
  }

  function newPolicy() {
    openModal(
      "Cadastrar seguro / apólice",
      `<form id="policyForm">${policyFields()}<div class="modal-actions"><button type="button" class="outline-btn" data-action="closeModal">Cancelar</button><button class="primary-btn">Salvar apólice</button></div></form>`
    );
  }

  function editPolicy(id) {
    const p = db.policies.find((x) => x.id === id);
    if (!p) return;
    openModal(
      "Editar seguro e apólice",
      `<form id="policyForm" data-edit-id="${esc(p.id)}">${policyFields(p)}<div class="modal-actions"><button type="button" class="outline-btn" data-action="closeModal">Cancelar</button><button class="primary-btn">Salvar alterações</button></div></form>`
    );
  }

  // ==================== CONTAS — NOTA FISCAL SIMPLIFICADA OC (UI & CRUD) ====================
  function renderContasOc() {
    checkOcThreeDayAlerts();
    const metrics = computeOcMetrics(db.contasOC);

    $("#ocStatsGrid").innerHTML =
      stat("Notas cadastradas", metrics.totalNotesCount, "🧾", `${metrics.totalInstallmentsCount} parcela(s) no total`) +
      stat("Valor total das notas", money(metrics.totalNotesValue), "＄", "Soma das notas fiscais OC") +
      stat("Total pago", money(metrics.totalPaid), "✓", "Parcelas liquidadas") +
      stat("Total a pagar", money(metrics.totalToPay), "◷", "Inclui a vencer, vencidas e aguardando") +
      stat("Aguardando confirmação", money(metrics.totalAwaiting), "⇄", "Pendentes de confirmação") +
      stat("Total vencido", money(metrics.totalOverdue), "!", "Parcelas vencidas não pagas") +
      stat("Próximos vencimentos", metrics.upcomingList.length, "⏰", "Nos próximos 7 dias / vencidas");

    $("#ocBreakdownGrid").innerHTML = `
      <div class="panel chart-panel" style="min-height:140px">
        <div class="panel-head"><div><h3>Total por empresa</h3><p class="muted">Buzin vs Eldorado</p></div></div>
        <div style="margin-top:10px" class="legend-list">
          <div class="legend-row"><span class="legend-dot"></span><span>Buzin</span><strong>${money(metrics.byCompany.Buzin || 0)}</strong></div>
          <div class="legend-row"><span class="legend-dot" style="opacity:0.7"></span><span>Eldorado</span><strong>${money(metrics.byCompany.Eldorado || 0)}</strong></div>
        </div>
      </div>
      <div class="panel chart-panel" style="min-height:140px">
        <div class="panel-head"><div><h3>Total por centro de custo</h3><p class="muted">LBM vs Buzin</p></div></div>
        <div style="margin-top:10px" class="legend-list">
          <div class="legend-row"><span class="legend-dot"></span><span>LBM</span><strong>${money(metrics.byCostCenter.LBM || 0)}</strong></div>
          <div class="legend-row"><span class="legend-dot" style="opacity:0.7"></span><span>Buzin</span><strong>${money(metrics.byCostCenter.Buzin || 0)}</strong></div>
        </div>
      </div>`;

    $("#ocUpcomingArea").innerHTML = metrics.upcomingList.length
      ? metrics.upcomingList
          .map(
            (u) => `<div class="activity-item">
              <span class="activity-dot" style="background:${
                u.daysLeft < 0 ? "var(--red)" : u.daysLeft <= 3 ? "var(--orange)" : "var(--blue)"
              }"></span>
              <div>
                <strong>NF ${esc(u.noteNumber)} · ${esc(u.supplier)} (${esc(u.company)} / CC: ${esc(u.costCenter)}) · Parcela ${u.installmentNumber}/${u.installmentTotal}</strong>
                <small>Valor: <strong>${money(u.amount)}</strong> · Vencimento: <strong>${date(u.dueDate)}</strong> · ${
                  u.daysLeft < 0
                    ? `Vencida há ${Math.abs(u.daysLeft)} dia(s)`
                    : u.daysLeft === 0
                      ? "Vence hoje"
                      : u.daysLeft === 3
                        ? "⚠️ ALERTA: Faltam exatamente 3 dias!"
                        : `Faltam ${u.daysLeft} dia(s)`
                }</small>
              </div>
            </div>`
          )
          .join("")
      : '<div class="empty-note">Nenhuma parcela com vencimento próximo ou vencida.</div>';

    // Filtros
    const q = ($("#ocSearch")?.value || "").toLowerCase();
    const fNum = ($("#ocFilterNumber")?.value || "").toLowerCase();
    const fSup = ($("#ocFilterSupplier")?.value || "").toLowerCase();
    const fDoc = ($("#ocFilterDoc")?.value || "").toLowerCase();
    const fComp = $("#ocFilterCompany")?.value || "";
    const fCc = $("#ocFilterCostCenter")?.value || "";
    const fSt = $("#ocFilterStatus")?.value || "";
    const fMo = $("#ocFilterMonth")?.value || "";
    const fYr = $("#ocFilterYear")?.value || "";
    const fDue = $("#ocFilterDueDate")?.value || "";

    const filteredNotes = db.contasOC.filter((note) => {
      const hay = [
        note.noteNumber,
        note.supplier,
        note.supplierDoc,
        note.company,
        note.costCenter,
        note.notes,
        note.paymentCondition,
      ]
        .join(" ")
        .toLowerCase();

      if (q && !hay.includes(q)) return false;
      if (fNum && !String(note.noteNumber || "").toLowerCase().includes(fNum)) return false;
      if (fSup && !String(note.supplier || "").toLowerCase().includes(fSup)) return false;
      if (fDoc && !String(note.supplierDoc || "").toLowerCase().includes(fDoc)) return false;
      if (fComp && note.company !== fComp) return false;
      if (fCc && note.costCenter !== fCc) return false;

      const insts = note.installments || [];
      if (fSt && !insts.some((i) => computeOcInstallmentStatus(i) === fSt)) return false;
      if (
        fMo &&
        (note.issueDate || "").slice(5, 7) !== fMo &&
        !insts.some((i) => (i.dueDate || "").slice(5, 7) === fMo)
      ) {
        return false;
      }
      if (
        fYr &&
        (note.issueDate || "").slice(0, 4) !== fYr &&
        !insts.some((i) => (i.dueDate || "").slice(0, 4) === fYr)
      ) {
        return false;
      }
      if (fDue && !insts.some((i) => i.dueDate === fDue)) return false;

      return true;
    });

    if ($("#ocListCount")) {
      $("#ocListCount").textContent = `${filteredNotes.length} de ${db.contasOC.length} nota(s)`;
    }

    $("#ocNotesList").innerHTML = filteredNotes.length
      ? filteredNotes
          .map((note) => {
            const insts = note.installments || [];
            insts.forEach((i) => (i.status = computeOcInstallmentStatus(i)));
            const openInsts = insts
              .filter((i) => i.status !== "Paga")
              .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
            const nextDue = openInsts[0]?.dueDate || "";
            const allPaid = insts.length > 0 && insts.every((i) => i.status === "Paga");
            const hasOverdue = insts.some((i) => i.status === "Vencida");
            const hasAwaiting = insts.some((i) => i.status === "Aguardando confirmação");
            const noteStatus = allPaid
              ? "Paga"
              : hasOverdue
                ? "Vencida"
                : hasAwaiting
                  ? "Aguardando confirmação"
                  : "A vencer";

            const isExpanded = expandedOcNotes.has(note.id);

            return `<div class="oc-note-card">
              <div class="oc-note-header" data-toggle-oc-note="${esc(note.id)}">
                <div class="oc-note-cell"><small>Nº DA NOTA</small><strong>${esc(note.noteNumber)}</strong></div>
                <div class="oc-note-cell"><small>EMPRESA</small><strong>${esc(note.company)}</strong></div>
                <div class="oc-note-cell"><small>FORNECEDOR</small><strong>${esc(note.supplier)}</strong></div>
                <div class="oc-note-cell"><small>CPF / CNPJ</small><strong>${esc(note.supplierDoc || "—")}</strong></div>
                <div class="oc-note-cell"><small>VALOR TOTAL</small><strong>${money(note.totalValue)}</strong></div>
                <div class="oc-note-cell"><small>CENTRO CUSTO</small><strong>${esc(note.costCenter)}</strong></div>
                <div class="oc-note-cell"><small>PARCELAS</small><strong>${insts.length}x (${esc(note.paymentCondition || "À vista")})</strong></div>
                <div class="oc-note-cell"><small>BOLETOS</small><span class="oc-boleto-badge ${normalizeBoletoStatus(note.boletoStatus) === "Todos recebidos" ? "received" : "pending"}">${esc(normalizeBoletoStatus(note.boletoStatus) === "Todos recebidos" ? "Todos os boletos recebidos" : "Ainda faltam boletos chegar")}</span></div>
                <div class="oc-note-cell"><small>PRÓX. VENC.</small><strong>${nextDue ? date(nextDue) : "Quitada"}</strong></div>
                <div class="oc-note-cell"><span class="status ${statusClass(noteStatus)}">${esc(noteStatus)}</span></div>
                <div class="oc-note-actions">
                  <button type="button" class="outline-btn" style="padding:6px 9px" data-edit-oc-note="${esc(note.id)}">Editar</button>
                  <button type="button" class="danger-btn" style="margin:0;padding:6px 9px" data-delete-oc-note="${esc(note.id)}">Excluir</button>
                </div>
              </div>
              ${
                isExpanded
                  ? `<div class="oc-installments-box">
                      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:8px">
                        <h4>Parcelas da NF ${esc(note.noteNumber)} · Emissão: ${date(note.issueDate)}${
                          note.notes ? ` · Obs.: ${esc(note.notes)}` : ""
                        }</h4>
                        <small class="muted">Soma das parcelas: ${money(
                          insts.reduce((s, i) => s + parseMoney(i.amount), 0)
                        )} (Total NF: ${money(note.totalValue)})</small>
                      </div>
                      <div class="table-wrap">
                        <table class="oc-inst-table">
                          <thead>
                            <tr>
                              <th>PARCELA</th>
                              <th>VALOR (R$)</th>
                              <th>DATA DE VENCIMENTO</th>
                              <th>SITUAÇÃO</th>
                              <th>DATA DO PAGAMENTO</th>
                            </tr>
                          </thead>
                          <tbody>
                            ${insts
                              .map(
                                (inst) => `<tr>
                                  <td><strong>${inst.number}/${insts.length}</strong></td>
                                  <td>
                                    <input class="oc-inst-input" type="text" inputmode="decimal"
                                      data-oc-inst-amount="${esc(note.id)}:${esc(inst.id)}"
                                      value="${esc(money(inst.amount))}" />
                                  </td>
                                  <td>
                                    <input class="oc-inst-input" type="date"
                                      data-oc-inst-due="${esc(note.id)}:${esc(inst.id)}"
                                      value="${esc(inst.dueDate || "")}" />
                                  </td>
                                  <td>
                                    <select class="oc-inst-input" data-oc-inst-status="${esc(note.id)}:${esc(inst.id)}">
                                      ${["A vencer", "Aguardando confirmação", "Paga", "Vencida"]
                                        .map(
                                          (stOpt) =>
                                            `<option value="${stOpt}" ${inst.status === stOpt ? "selected" : ""}>${stOpt}</option>`
                                        )
                                        .join("")}
                                    </select>
                                  </td>
                                  <td>
                                    ${
                                      inst.status === "Paga"
                                        ? `<input class="oc-inst-input" type="date"
                                            data-oc-inst-paiddate="${esc(note.id)}:${esc(inst.id)}"
                                            value="${esc(inst.paidDate || today())}" />`
                                        : '<span class="muted">—</span>'
                                    }
                                  </td>
                                </tr>`
                              )
                              .join("")}
                          </tbody>
                        </table>
                      </div>
                    </div>`
                  : ""
              }
            </div>`;
          })
          .join("")
      : '<div class="empty-note">Nenhuma nota fiscal OC encontrada. Clique em "＋ Nova Nota Fiscal OC" para cadastrar.</div>';
  }

  function contaOcFormHtml(note = {}) {
    const cond = note.paymentCondition || "";
    const parsedDays = parsePaymentConditionDays(cond);
    const qty = parsedDays.length || (note.installments?.length || 1);
    const total = parseMoney(note.totalValue);
    const previewParts = splitInstallmentsFirstWeighted(total, qty);

    return `<form id="contaOcForm" ${note.id ? `data-edit-id="${esc(note.id)}"` : ""}>
      <div class="modal-body-grid">
        <label>1. Número da nota fiscal *
          <input name="noteNumber" required value="${esc(note.noteNumber || "")}" placeholder="Ex.: 001245" />
        </label>
        <label>2. Empresa *
          <select name="company" required>
            <option value="Buzin" ${note.company === "Buzin" ? "selected" : ""}>Buzin</option>
            <option value="Eldorado" ${note.company === "Eldorado" ? "selected" : ""}>Eldorado</option>
          </select>
        </label>
        <label>3. Nome do fornecedor *
          <input name="supplier" required value="${esc(note.supplier || "")}" placeholder="Razão social ou nome" />
        </label>
        <label>4. CPF ou CNPJ do fornecedor *
          <input name="supplierDoc" required value="${esc(note.supplierDoc || "")}" placeholder="00.000.000/0001-00" />
        </label>
        <label>5. Data de emissão *
          <input name="issueDate" type="date" required value="${esc(note.issueDate || today())}" />
        </label>
        <label>6. Condição de pagamento (dias separados por /) *
          <input name="paymentCondition" required value="${esc(cond)}" placeholder="Ex.: 03 ou 03/20/27 ou 03/06/07" />
        </label>
        <label>7. Valor total (R$) *
          <input name="totalValue" inputmode="decimal" required value="${esc(total ? money(total) : "")}" placeholder="R$ 3.000,00" />
        </label>
        <label>8. Quantidade de parcelas (automático)
          <input name="installmentCountPreview" id="ocQtyPreview" readonly value="${qty} parcela(s)" />
        </label>
        <label>9. Centro de custo *
          <select name="costCenter" required>
            <option value="LBM" ${note.costCenter === "LBM" ? "selected" : ""}>LBM</option>
            <option value="Buzin" ${note.costCenter === "Buzin" ? "selected" : ""}>Buzin</option>
          </select>
        </label>
        <label>11. Recebimento dos boletos
          <select name="boletoStatus">
            <option value="Ainda faltam boletos chegar" ${normalizeBoletoStatus(note.boletoStatus) !== "Todos recebidos" ? "selected" : ""}>Ainda faltam boletos chegar</option>
            <option value="Todos recebidos" ${normalizeBoletoStatus(note.boletoStatus) === "Todos recebidos" ? "selected" : ""}>Todos os boletos recebidos</option>
          </select>
        </label>
        <label>Prévia das parcelas
          <output id="ocInstallmentsPreviewText" style="font-size:10px;color:var(--blue)">${
            total > 0
              ? previewParts.map((v, idx) => `${idx + 1}/${qty}: ${money(v)}`).join(" | ")
              : "Informe valor e condição"
          }</output>
        </label>
        <label class="span-2">10. Observações
          <textarea name="notes" rows="2" placeholder="Observações adicionais da nota fiscal...">${esc(note.notes || "")}</textarea>
        </label>
      </div>
      <div class="modal-actions">
        <button type="button" class="outline-btn" data-action="closeModal">Cancelar</button>
        <button type="submit" class="primary-btn">Salvar Nota Fiscal OC</button>
      </div>
    </form>`;
  }

  function newContaOc() {
    openModal("Cadastrar Nota Fiscal Simplificada OC", contaOcFormHtml());
  }

  function editContaOc(id) {
    const note = db.contasOC.find((n) => String(n.id) === String(id));
    if (!note) {
      notify("Nota fiscal não encontrada.");
      return;
    }
    openModal(`Editar Nota Fiscal OC — ${note.noteNumber}`, contaOcFormHtml(note));
  }

  function openOcAlertHistoryModal() {
    const emailTemplate = `Destinatários previstos (integração futura em servidor):
- Chaiane Gerevini: chaiane.gerevini@buzintransportes.com.br
- Valdenir Freitas: valdenir.freitas@buzintransportes.com.br

Assunto: ALERTA – PAGAMENTO PRÓXIMO DO VENCIMENTO

Nota técnica: Nesta versão local (sem Supabase/servidor), os alertas são verificados e exibidos na Central quando aberta, sem envio automático de e-mail em segundo plano.`;

    const logsHtml = db.ocAlertsLog.length
      ? db.ocAlertsLog
          .map(
            (l) => `<div class="workflow-record">
              <strong>NF ${esc(l.noteNumber)} · ${esc(l.supplier)} · Parcela ${esc(l.installmentLabel)}</strong>
              <p>Empresa: ${esc(l.company)} · CC: ${esc(l.costCenter)} · Valor: ${money(l.amount)} · Vencimento: ${date(l.dueDate)} (${l.daysLeft} dias restantes)</p>
              <small>Registrado em: ${new Date(l.triggeredAt).toLocaleString("pt-BR")}</small>
            </div>`
          )
          .join("")
      : '<p class="muted">Nenhum alerta de 3 dias disparado até o momento.</p>';

    openModal(
      "Alertas de Vencimento (3 dias) e Estrutura de E-mail",
      `<div class="copy-box" style="margin-bottom:14px">${esc(emailTemplate)}</div>
      <h4 style="margin:0 0 8px;font:700 12px Manrope">Histórico de alertas registrados (${db.ocAlertsLog.length})</h4>
      <div style="max-height:240px;overflow:auto">${logsHtml}</div>
      <div class="modal-actions"><button type="button" class="primary-btn" data-action="closeModal">Fechar</button></div>`
    );
  }

  // ==================== INDICADORES ====================
  function renderIndicators() {
    const mo = $("#indicatorMonth")?.value || "";
    const yr = $("#indicatorYear")?.value || "";
    const c = db.cases.filter(
      (x) =>
        (!mo || (x.eventDate || "").slice(5, 7) === mo) &&
        (!yr || (x.eventDate || "").slice(0, 4) === yr)
    );

    const dedSummary = computeDriverDeductionsSummary(c);

    $("#indicatorStats").innerHTML =
      stat("Acidentes / eventos", c.length, "▤", "Total no período") +
      stat("Colisões", c.filter((x) => x.nature === "Colisão").length, "✳") +
      stat("Abalroamentos", c.filter((x) => x.nature === "Abalroamento").length, "↔") +
      stat(
        "Total descontado dos motoristas",
        money(dedSummary.totalAmount),
        "＄",
        `${dedSummary.totalCasesWithDeduction} processo(s) com desconto`
      );

    ($("#responsibilityChart") || {}).innerHTML = legendChart(
      countBy(c, (x) => x.responsibility || "Não informado")
    );

    const drivers = Object.entries(
      countBy(
        c.filter((x) => displayDriverName(x.driver)),
        (x) => displayDriverName(x.driver)
      )
    ).filter(([, total]) => total > 1);

    drivers.sort((a, b) => b[1] - a[1]);
    if ($("#repeatDriversCount")) $("#repeatDriversCount").textContent = `${drivers.length} motorista(s) reincidente(s)`;
    ($("#repeatDrivers") || {}).innerHTML =
      drivers
        .map(
          ([name, total]) =>
            `<tr><td>${esc(name)}</td><td>${total}</td><td>${esc(
              c
                .filter((x) => normalizeDriverKey(x.driver) === normalizeDriverKey(name))
                .map((x) => x.protocol)
                .filter(Boolean)
                .join(", ")
            )}</td></tr>`
        )
        .join("") ||
      '<tr><td colspan="3" class="empty-note">Nenhum motorista reincidente identificado.</td></tr>';
  }

  // ==================== EXPORTAÇÕES EXCEL & CSV ====================
  function formatMoneyBRCell(v) {
    return money(parseMoney(v));
  }

  function exportIndicatorsExcel() {
    const mo = $("#indicatorMonth")?.value || "";
    const yr = $("#indicatorYear")?.value || "";
    const cases = db.cases.filter(c =>
      (!mo || (c.eventDate || "").slice(5, 7) === mo) &&
      (!yr || (c.eventDate || "").slice(0, 4) === yr)
    );
    const keyOf = c => normalizeDriverKey(c.driver);
    const groups = new Map();
    cases.filter(c => displayDriverName(c.driver)).forEach(c => {
      const key = keyOf(c);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    });
    const repeatGroups = [...groups.entries()].filter(([, rows]) => rows.length > 1)
      .sort((a,b) => b[1].length-a[1].length);
    const escCell = v => String(v ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
    const caseCols = [
      ["Motorista", c=>c.driver], ["Quantidade de registros", c=>groups.get(keyOf(c))?.length || 1],
      ["Protocolo", c=>c.protocol], ["Data da ocorrência", c=>date(c.eventDate)], ["Natureza", c=>c.nature],
      ["Placa", c=>c.plate], ["Frota", c=>c.fleet], ["Cliente", c=>c.client], ["Local", c=>c.location],
      ["Cidade", c=>c.city], ["UF", c=>c.state], ["Responsabilidade", c=>c.responsibility], ["Situação", c=>c.status],
      ["Valor descontado", c=>money(c.deductionAmount)], ["Descrição", c=>c.description]
    ];
    const makeTable = (cols, rows) => `<table><thead><tr>${cols.map(([h])=>`<th>${escCell(h)}</th>`).join("")}</tr></thead><tbody>${rows.map(row=>`<tr>${cols.map(([,get])=>`<td>${escCell(get(row))}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
    const repeatRows = repeatGroups.flatMap(([, rows]) => rows);
    const repeatSummary = repeatGroups.map(([, rows]) => ({driver:displayDriverName(rows[0].driver), count:rows.length, protocols:rows.map(c=>c.protocol).filter(Boolean).join(", ")}));
    const summaryTable = `<table><thead><tr><th>Motorista</th><th>Quantidade de registros</th><th>Processos</th></tr></thead><tbody>${repeatSummary.map(r=>`<tr><td>${escCell(r.driver)}</td><td>${r.count}</td><td>${escCell(r.protocols)}</td></tr>`).join("")}</tbody></table>`;
    const html = `<html><head><meta charset="utf-8"><style>body{font-family:Arial}h2{color:#14243D;margin-top:24px}table{border-collapse:collapse;width:100%;margin-bottom:20px}th{background:#14243D;color:#fff;font-weight:bold}th,td{border:1px solid #999;padding:6px;white-space:normal;mso-number-format:"\\@"}</style></head><body><h1>Indicadores de Sinistros — Central V5</h1><p>Período: ${mo || "Todos os meses"} / ${yr || "Todos os anos"}</p><h2>Resumo de motoristas reincidentes</h2>${summaryTable}<h2>Todos os registros dos motoristas reincidentes</h2>${makeTable(caseCols,repeatRows)}<h2>Sinistros do período filtrado</h2>${makeTable(caseCols,cases)}</body></html>`;
    download("\ufeff"+html,"indicadores-motoristas-reincidentes-"+today()+".xls","application/vnd.ms-excel;charset=utf-8");
    notify("Excel de indicadores exportado com resumo e todos os registros dos motoristas reincidentes.");
  }

  function exportDashboardExcel() {
    const q = ($("#caseSearch")?.value || "").toLowerCase();
    const nat = ($("#natureFilter")?.value || "").toLowerCase();
    const mo = $("#monthFilter")?.value || $("#dashboardMonthFilter")?.value || "";
    const yr = $("#yearFilter")?.value || $("#dashboardYearFilter")?.value || "";

    let filteredCases = db.cases.filter((c) => {
      const third = (c.thirdParties || legacyThirdsSafe(c))
        .flatMap((t) => [t.name, t.plate, t.model, t.phone])
        .join(" ");
      const hay = [
        c.protocol,
        c.plate,
        c.driver,
        c.client,
        c.fleet,
        c.cargo,
        c.nature,
        c.location,
        c.city,
        c.state,
        c.description,
        c.responsibility,
        c.status,
        third,
        c.insurer,
        c.insurerProtocol,
      ]
        .join(" ")
        .toLowerCase();
      return (
        hay.includes(q) &&
        (!nat || String(c.nature || "").toLowerCase().includes(nat)) &&
        (!mo || (c.eventDate || "").slice(5, 7) === mo) &&
        (!yr || (c.eventDate || "").slice(0, 4) === yr)
      );
    });

    if (( $("#dashboardExportFilter")?.value || "all") === "recurrent") {
      const counts = countBy(filteredCases.filter(c => displayDriverName(c.driver)), c => normalizeDriverKey(c.driver));
      filteredCases = filteredCases.filter(c => displayDriverName(c.driver) && (counts[normalizeDriverKey(c.driver)] || 0) > 1);
    }

    const columns = [
      ["Protocolo Interno", (c) => c.protocol || ""],
      ["Próxima providência / observação", (c) => c.nextSteps || c.observation || c.notes || ""],
      ["Situação", (c) => c.status || ""],
      ["Tipo Acompanhamento Corretora", (c) => c.brokerTrack || ""],
      ["Seguradora", (c) => c.insurer || c.flows?.broker?.insurer || ""],
      ["Protocolo da Seguradora", (c) => c.insurerProtocol || c.flows?.broker?.number || ""],
      ["Data da Ocorrência", (c) => date(c.eventDate)],
      ["Hora da Ocorrência", (c) => c.eventTime || ""],
      ["Natureza do Sinistro", (c) => c.nature || ""],
      ["Frota", (c) => c.fleet || ""],
      ["Placa do Cavalo", (c) => c.plate || ""],
      ["Placa Carreta 1", (c) => c.trailer1 || ""],
      ["Placa Carreta 2", (c) => c.trailer2 || ""],
      ["Placa Carreta 3", (c) => c.trailer3 || ""],
      ["Motorista", (c) => c.driver || ""],
      ["Veículo Carregado", (c) => c.loaded || ""],
      ["Carga Transportada", (c) => c.cargo || ""],
      ["Cliente / Embarcador", (c) => c.client || ""],
      ["Endereço / Local", (c) => c.location || ""],
      ["Cidade", (c) => c.city || ""],
      ["UF", (c) => c.state || ""],
      ["Rodovia", (c) => c.highway || ""],
      ["KM", (c) => c.km || ""],
      ["Latitude", (c) => c.latitude || ""],
      ["Longitude", (c) => c.longitude || ""],
      ["Número do Boletim de Ocorrência", (c) => c.occurrenceNumber || ""],
      ["Responsabilidade", (c) => c.responsibility || ""],
      ["Houve Terceiro", (c) => c.hasThird || "Não"],
      ["Quantidade de Terceiros", (c) => Number(c.thirdCount || 0)],
      [
        "Terceiros Envolvidos",
        (c) =>
          (c.thirdParties || legacyThirdsSafe(c))
            .map((t) =>
              [t.name, t.plate, t.model, t.phone, t.budget ? money(t.budget) : ""]
                .filter(Boolean)
                .join(" - ")
            )
            .join(" | "),
      ],
      ["Desconto do Motorista", (c) => formatMoneyBRCell(c.deductionAmount)],
      ["Observação do Desconto", (c) => c.deductionNotes || ""],
      ["Complemento do Desconto", (c) => c.deductionExtra || ""],
      ["Documentos na Pasta", (c) => c.folderDocsAdded || "Não"],
      ["Próxima Revisão", (c) => date(c.nextReviewDate)],
      ["Descrição do Acidente", (c) => c.description || ""],
      ["Nome da Pasta", (c) => c.folderName || folderNameFor(c)],
    ];

    const cell = (v) =>
      String(v ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

    const headersHtml = columns.map(([h]) => `<th>${cell(h)}</th>`).join("");
    const rowsHtml = filteredCases
      .map(
        (c) =>
          `<tr>${columns
            .map(([, getter]) => `<td>${cell(getter(c))}</td>`)
            .join("")}</tr>`
      )
      .join("");

    const html = `<html><head><meta charset="utf-8"><style>table{border-collapse:collapse}th{background:#14243D;color:#ffffff;font-weight:bold}th,td{border:1px solid #999;padding:6px;white-space:normal;mso-number-format:"\\@"}</style></head><body><h2>Relatório de Sinistros — Central V5</h2><table><thead><tr>${headersHtml}</tr></thead><tbody>${rowsHtml}</tbody></table></body></html>`;

    download(
      "\ufeff" + html,
      "sinistros-relatorio-" + today() + ".xls",
      "application/vnd.ms-excel;charset=utf-8"
    );
    notify("Planilha Excel de sinistros exportada com cabeçalhos organizados.");
  }

  function exportPoliciesExcel() {
    const headers = [
      "Título (Seguradora + Tipo)",
      "Mês de Referência",
      "Tipo",
      "Seguro",
      "Seguradora",
      "Corretor",
      "Vigência",
      "Início da Vigência",
      "Fim da Vigência",
      "Segurado",
      "Número da Apólice",
      "Valor Anual",
      "Parcelamento",
      "Quantidade de Parcelas",
      "Responsável",
      "Pago 2026",
      "Status",
      "Observação",
    ];

    const now = today();
    const rows = db.policies.map((p) => {
      const days = p.endDate ? diffDaysISO(p.endDate, now) : null;
      const status = p.renewed
        ? "Renovada"
        : days === null
          ? "Sem vigência"
          : days < 0
            ? "Vencida"
            : days <= 60
              ? "Próxima do vencimento"
              : "Vigente";

      return [
        [p.insurer, p.type || p.insuranceName].filter(Boolean).join(" + "),
        p.referenceMonth || "",
        p.type || "",
        p.insuranceName || p.type || "",
        p.insurer || "",
        p.brokerName || "",
        p.vigencia || `${date(p.startDate)} a ${date(p.endDate)}`,
        date(p.startDate),
        date(p.endDate),
        p.insured || "",
        p.number || "",
        formatMoneyBRCell(p.value),
        p.installmentPlan || "",
        p.installments || 1,
        p.responsible || "",
        formatMoneyBRCell(p.paid2026),
        status,
        p.notes || "",
      ];
    });

    const cell = (v) =>
      String(v ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

    const table = `<table><thead><tr>${headers.map((h) => `<th>${cell(h)}</th>`).join("")}</tr></thead><tbody>${rows
      .map((row) => `<tr>${row.map((v) => `<td>${cell(v)}</td>`).join("")}</tr>`)
      .join("")}</tbody></table>`;

    download(
      "\ufeff" +
        `<html><head><meta charset="utf-8"><style>table{border-collapse:collapse}th{background:#14243D;color:#fff;font-weight:bold}th,td{border:1px solid #999;padding:6px;mso-number-format:"\\@"}</style></head><body>${table}</body></html>`,
      "seguros-e-apolices-" + today() + ".xls",
      "application/vnd.ms-excel;charset=utf-8"
    );
    notify("Planilha Excel de seguros e apólices exportada.");
  }


  function downloadPresentation(title, subtitle, slides) {
    if (!window.PptxGenJS) {
      const lib = document.createElement("script");
      lib.src = "https://cdn.jsdelivr.net/npm/pptxgenjs@3.12.0/dist/pptxgen.bundle.js";
      lib.onload = () => downloadPresentation(title, subtitle, slides);
      lib.onerror = () => { lib.remove(); notify("Gerador de PowerPoint não carregou. Verifique a internet."); };
      return document.head.appendChild(lib);
    }
    const name = `${title.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${today()}.pptx`;
    gerarPptx(title, subtitle, slides, name)
      .then(() => notify("Apresentação .pptx gerada."))
      .catch((e) => { console.error(e); notify("Erro ao gerar a apresentação."); });
  }

  function exportSinistrosPpt() {
    renderCases();
    const linha = (cols, tag) => `<tr>${cols.map((v) => `<${tag}>${esc(v || "—")}</${tag}>`).join("")}</tr>`;
    const tabela = `<table>${linha(["Data", "Placa", "Motorista", "Cliente", "Carga", "Natureza"], "th")}${lastCaseRows.map((c) => linha([c.eventDate ? date(c.eventDate) : "", c.plate, c.driver, c.client, c.cargo, c.nature], "td")).join("")}</table>`;
    downloadPresentation("Sinistros", "Lista conforme os filtros da tela", [{ title: "Sinistros", body: `${lastCaseRows.length} registro(s)`, content: tabela }]);
  }

  function exportDashboardPpt() {
    const mo = $("#dashboardMonthFilter")?.value || "", yr = $("#dashboardYearFilter")?.value || "";
    let cases = db.cases.filter(c => (!mo || (c.eventDate||"").slice(5,7)===mo) && (!yr || (c.eventDate||"").slice(0,4)===yr));
    const recurrent = Object.entries(countBy(cases.filter(c=>displayDriverName(c.driver)), c=>displayDriverName(c.driver))).filter(([,n])=>n>1).sort((a,b)=>b[1]-a[1]);
    if (( $("#dashboardExportFilter")?.value || "all") === "recurrent") { const keys = new Set(recurrent.map(([name])=>name)); cases = cases.filter(c=>keys.has(displayDriverName(c.driver))); }
    const byStatus = countBy(cases,c=>c.status||"Em andamento");
    const byNature = countBy(cases,c=>c.nature||"Não informado");
    const metrics = `<div class="metric-grid"><div class="metric"><strong>${cases.length}</strong><span>Sinistros cadastrados</span></div><div class="metric"><strong>${recurrent.length}</strong><span>Motoristas reincidentes</span></div><div class="metric"><strong>${money(cases.reduce((s,c)=>s+parseMoney(c.deductionAmount),0))}</strong><span>Total descontado</span></div></div>`;
    const table = obj => `<table><thead><tr><th>Categoria</th><th>Quantidade</th></tr></thead><tbody>${Object.entries(obj).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`<tr><td>${esc(k)}</td><td>${v}</td></tr>`).join("")}</tbody></table>`;
    downloadPresentation("Dashboard Central de Sinistros", "Apresentação executiva", [{title:"Dashboard de Sinistros",body:`Posição em ${date(today())}`,content:metrics},{title:"Sinistros por natureza",body:"Principais eventos registrados.",content:table(byNature)},{title:"Motoristas reincidentes",body:"Motoristas com mais de um registro.",content:table(Object.fromEntries(recurrent))}]);
  }

  function exportIndicatorsPpt() {
    const mo=$("#indicatorMonth")?.value||"", yr=$("#indicatorYear")?.value||"";
    const cases=db.cases.filter(c=>(!mo||(c.eventDate||"").slice(5,7)===mo)&&(!yr||(c.eventDate||"").slice(0,4)===yr));
    const groups=countBy(cases.filter(c=>displayDriverName(c.driver)),c=>displayDriverName(c.driver));
    const rec=Object.entries(groups).filter(([,n])=>n>1).sort((a,b)=>b[1]-a[1]);
    const table=`<table><thead><tr><th>Motorista</th><th>Sinistros</th></tr></thead><tbody>${rec.map(([n,v])=>`<tr><td>${esc(n)}</td><td>${v}</td></tr>`).join("")}</tbody></table>`;
    downloadPresentation("Indicadores de Sinistros", "Indicadores e reincidência", [{title:"Indicadores do período",body:`${mo||"Todos os meses"} / ${yr||"Todos os anos"}`,content:`<div class="metric-grid"><div class="metric"><strong>${cases.length}</strong><span>Sinistros</span></div><div class="metric"><strong>${rec.length}</strong><span>Motoristas reincidentes</span></div><div class="metric"><strong>${money(cases.reduce((s,c)=>s+parseMoney(c.deductionAmount),0))}</strong><span>Descontos registrados</span></div></div>`},{title:"Motoristas reincidentes",body:"Motoristas com mais de um sinistro no período filtrado.",content:table}]);
  }

  function exportContasOcPpt() {
    const m=computeOcMetrics(db.contasOC);
    const rows=db.contasOC.map(n=>`<tr><td>${esc(n.noteNumber)}</td><td>${esc(n.supplier)}</td><td>${esc(n.company)}</td><td>${money(n.totalValue)}</td><td>${(n.installments||[]).length}</td><td>${esc(n.boletoStatus||"—")}</td></tr>`).join("");
    downloadPresentation("Contas OC", "Resumo financeiro das notas fiscais", [{title:"Contas OC — Resumo",body:"Posição consolidada das notas fiscais cadastradas.",content:`<div class="metric-grid"><div class="metric"><strong>${m.totalNotesCount}</strong><span>Notas cadastradas</span></div><div class="metric"><strong>${money(m.totalPaid)}</strong><span>Total pago</span></div><div class="metric"><strong>${money(m.totalToPay)}</strong><span>Total a pagar</span></div></div>`},{title:"Notas fiscais OC",body:"Relação de notas e situação dos boletos.",content:`<table><thead><tr><th>NF</th><th>Fornecedor</th><th>Empresa</th><th>Valor</th><th>Parcelas</th><th>Boletos</th></tr></thead><tbody>${rows}</tbody></table>`}]);
  }

  function exportContasOcExcel() {
    const headers = [
      "Número da Nota Fiscal",
      "Empresa",
      "Fornecedor",
      "CPF/CNPJ",
      "Data de Emissão",
      "Condição de Pagamento",
      "Valor Total da Nota",
      "Centro de Custo",
      "Parcela",
      "Valor da Parcela",
      "Data de Vencimento",
      "Situação da Parcela",
      "Recebimento dos Boletos",
      "Data do Pagamento",
      "Observações da Nota",
    ];

    const rows = [];
    db.contasOC.forEach((note) => {
      const insts = note.installments || [];
      insts.forEach((inst) => {
        const effSt = computeOcInstallmentStatus(inst);
        rows.push([
          note.noteNumber || "",
          note.company || "",
          note.supplier || "",
          note.supplierDoc || "",
          date(note.issueDate),
          note.paymentCondition || "",
          formatMoneyBRCell(note.totalValue),
          note.costCenter || "",
          `${inst.number}/${insts.length}`,
          formatMoneyBRCell(inst.amount),
          date(inst.dueDate),
          effSt,
          normalizeBoletoStatus(note.boletoStatus) === "Todos recebidos" ? "Todos os boletos recebidos" : "Ainda faltam boletos chegar",
          inst.paidDate ? date(inst.paidDate) : "",
          note.notes || "",
        ]);
      });
    });

    const cell = (v) =>
      String(v ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

    const table = `<table><thead><tr>${headers.map((h) => `<th>${cell(h)}</th>`).join("")}</tr></thead><tbody>${rows
      .map((row) => `<tr>${row.map((v) => `<td>${cell(v)}</td>`).join("")}</tr>`)
      .join("")}</tbody></table>`;

    download(
      "\ufeff" +
        `<html><head><meta charset="utf-8"><style>table{border-collapse:collapse}th{background:#14243D;color:#fff;font-weight:bold}th,td{border:1px solid #999;padding:6px;mso-number-format:"\\@"}</style></head><body><h2>Contas – Nota Fiscal Simplificada OC</h2>${table}</body></html>`,
      "contas-nf-simplificada-oc-" + today() + ".xls",
      "application/vnd.ms-excel;charset=utf-8"
    );
    notify("Planilha Excel de Contas OC exportada.");
  }

  function exportCSV() {
    const mo = $("#indicatorMonth")?.value || $("#monthFilter")?.value || "";
    const yr = $("#indicatorYear")?.value || $("#yearFilter")?.value || "";
    const records = db.cases.filter(
      (c) =>
        (!mo || (c.eventDate || "").slice(5, 7) === mo) &&
        (!yr || (c.eventDate || "").slice(0, 4) === yr)
    );
    const cols = [
      ["Protocolo Interno", (c) => c.protocol],
      ["Seguradora", (c) => c.insurer],
      ["Protocolo Seguradora", (c) => c.insurerProtocol],
      ["Data Ocorrência", (c) => date(c.eventDate)],
      ["Natureza", (c) => c.nature],
      ["Frota", (c) => c.fleet],
      ["Placa", (c) => c.plate],
      ["Motorista", (c) => c.driver],
      ["Cliente", (c) => c.client],
      ["Carga", (c) => c.cargo],
      ["Responsabilidade", (c) => c.responsibility],
      ["Situação", (c) => c.status],
      ["Desconto Motorista", (c) => formatMoneyBRCell(c.deductionAmount)],
      ["Observação Desconto", (c) => c.deductionNotes],
      ["Cidade/UF", (c) => formatCityState(c)],
      ["Descrição", (c) => c.description],
    ];
    const lines = [
      cols.map(([h]) => `"${h}"`).join(";"),
      ...records.map((c) =>
        cols
          .map(([, fn]) => `"${String(fn(c) ?? "").replace(/"/g, '""')}"`)
          .join(";")
      ),
    ];
    download(
      "\ufeff" + lines.join("\n"),
      "indicadores-sinistros-" + (yr || "todos") + "-" + (mo || "todos") + ".csv",
      "text/csv;charset=utf-8"
    );
  }

  function download(content, name, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }

  function backup() {
    download(
      JSON.stringify(db, null, 2),
      "backup-central-sinistros-v5-" + today() + ".json",
      "application/json"
    );
    notify("Backup JSON exportado.");
  }

  function normalizarDados(data) {
    if (!data || !Array.isArray(data.cases)) throw Error("Estrutura inválida");
    const out = { ...emptyDB(), ...data };
    out.settings = { ...emptyDB().settings, ...(data.settings || {}) };
    out.cases = data.cases.map((c) => migrateCaseRecord(c, data.brokers || [])).filter(Boolean);
    out.policies = (data.policies || []).map(migratePolicyRecord).filter(Boolean);
    out.contasOC = (data.contasOC || []).map(migrateContaOc).filter(Boolean);
    return out;
  }

  // Junta por id; em caso de repetição fica o registro atualizado por último.
  function juntarDados(novo) {
    const out = { ...db };
    ["cases", "documents", "payments", "policies", "activities", "brokers", "contasOC", "ocAlertsLog"].forEach((k) => {
      const mapa = new Map();
      [...(db[k] || []), ...(novo[k] || [])].forEach((item) => {
        const id = item?.id != null ? String(item.id) : JSON.stringify(item);
        const atual = mapa.get(id);
        if (!atual || String(item.updatedAt || "") >= String(atual.updatedAt || "")) mapa.set(id, item);
      });
      out[k] = [...mapa.values()];
    });
    return out;
  }

  function aplicarBackup(data, modo = "juntar") {
    const novo = normalizarDados(data);
    db = modo === "substituir" ? novo : juntarDados(novo);
    saveDB();
    renderAll();
  }

  function importBackup(file) {
    const r = new FileReader();
    r.onload = () => {
      try {
        const data = JSON.parse(r.result);
        let modo = "juntar";
        if (!confirm("OK = ADICIONAR o backup aos dados atuais.\nCancelar = ver a opção de substituir.")) {
          if (!confirm("SUBSTITUIR todos os dados atuais pelo backup?")) return;
          modo = "substituir";
        }
        aplicarBackup(data, modo);
        notify("Backup importado com sucesso.");
        setView("dashboard");
      } catch (e) {
        console.error(e);
        notify("Arquivo de backup inválido ou incompatível.");
      }
    };
    r.readAsText(file);
  }

  function demoData() {
    if (db.cases.some((c) => c.demo)) {
      notify("Os dados de demonstração já estão carregados.");
      return;
    }
    const samples = [
      [
        "Colisão",
        "JDM0B62",
        "EDILBERTO GARIGHAN",
        "Cliente Exemplo Sul",
        "Responsabilidade da Buzin",
        "Com a corretora",
        true,
        1500,
      ],
      [
        "Abalroamento",
        "RTA3C19",
        "MARCOS EXEMPLO",
        "Transportes Modelo",
        "Em análise",
        "Em andamento",
        false,
        0,
      ],
      [
        "Tombamento",
        "ABC1D23",
        "JOÃO DEMONSTRAÇÃO",
        "Indústria Fictícia",
        "Culpa do terceiro",
        "Em análise",
        true,
        850,
      ],
    ];
    samples.forEach((s, i) => {
      const d = {
        id: uid(),
        protocol: `DEMO-${Date.now().toString().slice(-6)}-${i + 1}`,
        insurer: i === 0 ? "Porto Seguro" : "",
        insurerProtocol: i === 0 ? `SEG-998${i + 1}` : "",
        flows: {
          broker: i === 0 ? { insurer: "Porto Seguro", number: `SEG-998${i + 1}`, status: "Aberto no portal" } : {},
          legal: {},
          negotiations: [],
          internal: {},
        },
        openedAt: today(),
        eventDate: today(),
        eventTime: "09:30",
        nature: s[0],
        plate: s[1],
        driver: s[2],
        client: s[3],
        responsibility: s[4],
        status: s[5],
        hasThird: s[6] ? "Sim" : "Não",
        thirdName: s[6] ? "Terceiro DEMO" : "",
        thirdPlate: s[6] ? "XYZ9A88" : "",
        thirdBudget: s[6] ? 2400 : 0,
        deductionAmount: s[7],
        deductionNotes: s[7] > 0 ? "Desconto demonstrativo" : "",
        description: "REGISTRO FICTÍCIO PARA DEMONSTRAÇÃO. Não representa ocorrência real.",
        cargo: "Carga de demonstração",
        fleet: "Buzin",
        city: "Porto Alegre",
        state: "RS",
        demo: true,
        createdAt: new Date().toISOString(),
        folderName: "",
      };
      d.folderName = folderNameFor(d);
      db.cases.push(d);
      logActivity(d.id, "Registro DEMO criado", "Dados fictícios de demonstração");
    });
    saveDB();
    renderAll();
    notify("Registros fictícios adicionados.");
  }

  function folderStructure(c) {
    return `${c.folderName || folderNameFor(c)}\n\n${[
      "01 - DOCUMENTOS DO MOTORISTA",
      "02 - DOCUMENTOS DO VEÍCULO",
      "03 - DOCUMENTOS DA CARGA",
      "04 - FOTOS E VÍDEOS",
      "05 - COMUNICAÇÕES",
      "06 - DOCUMENTOS DE TERCEIROS",
      "07 - BOLETIM DE OCORRÊNCIA",
      "08 - CORRETORA E SEGURADORA",
      "09 - ORÇAMENTOS E PAGAMENTOS",
      "10 - JURÍDICO",
      "11 - OUTROS DOCUMENTOS",
    ].join("\n")}`;
  }

  function openTextModal(title, content, copyLabel = "Copiar texto") {
    openModal(
      title,
      `<div class="copy-box">${esc(content)}</div><div class="modal-actions"><button class="primary-btn" data-copy="${encodeURIComponent(
        content
      )}">${esc(copyLabel)}</button></div>`
    );
  }

  function openFlowForm(kind) {
    const c = getCase(currentId);
    if (!c) return;
    c.flows ||= { broker: {}, legal: {}, negotiations: [], internal: {} };
    const f =
      kind === "negotiation"
        ? {}
        : (c.flows[kind] ||=
            kind === "broker"
              ? { insurer: c.insurer || "", number: c.insurerProtocol || "" }
              : {});

    const fields =
      kind === "broker"
        ? [
            ["insurer", "Seguradora"],
            ["number", "Protocolo da seguradora"],
            ["openedAt", "Data de abertura", "date"],
            ["coverage", "Cobertura"],
            ["sentDocs", "Documentos enviados"],
            ["pendingDocs", "Documentos pendentes"],
            ["status", "Status"],
            ["notes", "Observações", "textarea"],
          ]
        : kind === "legal"
          ? [
              ["responsible", "Responsável"],
              ["number", "Processo judicial ou administrativo"],
              ["referredAt", "Data de encaminhamento", "date"],
              ["sentDocs", "Documentos enviados"],
              ["status", "Situação"],
              ["nextSteps", "Próximas providências", "textarea"],
              ["notes", "Observações", "textarea"],
            ]
          : [
              ["thirdName", "Terceiro relacionado"],
              ["requested", "Valor solicitado"],
              ["negotiated", "Valor negociado"],
              ["agreed", "Valor acordado"],
              ["status", "Situação da negociação"],
              ["contactDate", "Data de contato", "date"],
              ["contactResponsible", "Responsável pelo contato"],
              ["notes", "Histórico / observações", "textarea"],
            ];

    const body = `<form id="flowForm" data-flow-kind="${kind}"><div class="modal-body-grid">${fields
      .map(
        ([name, label, type]) =>
          `<label>${label}${
            type === "textarea"
              ? `<textarea name="${name}">${esc(f[name] || "")}</textarea>`
              : `<input name="${name}" ${type ? `type="${type}"` : ""} value="${esc(f[name] || "")}" />`
          }</label>`
      )
      .join("")}</div><div class="modal-actions"><button type="button" class="outline-btn" data-action="closeModal">Cancelar</button><button class="primary-btn">Salvar</button></div></form>`;

    openModal(
      kind === "broker"
        ? "Editar Seguradora e Protocolo"
        : kind === "legal"
          ? "Acompanhamento jurídico"
          : "Nova negociação com terceiro",
      body
    );
  }

  function saveFlowForm(form) {
    const c = getCase(currentId);
    if (!c) return;
    const kind = form.dataset.flowKind;
    const values = Object.fromEntries(new FormData(form));
    c.flows ||= { broker: {}, legal: {}, negotiations: [], internal: {} };

    if (kind === "negotiation") {
      values.id = uid();
      values.createdAt = new Date().toISOString();
      c.flows.negotiations.push(values);
      logActivity(
        c.id,
        "Negociação iniciada",
        `${values.thirdName || "Terceiro"} · solicitado ${values.requested || "não informado"}`
      );
    } else {
      const previous = c.flows[kind] || {};
      c.flows[kind] = { ...previous, ...values, updatedAt: new Date().toISOString() };
      if (kind === "broker") {
        syncInsurerFields(c, values.insurer, values.number);
      }
      const label = kind === "broker" ? "Seguradora/Corretora" : "Jurídico";
      logActivity(c.id, `${label} atualizado`, `Protocolo: ${values.number || "—"}`);
    }
    saveDB();
    closeModal();
    showDetail(c.id);
    notify("Informações atualizadas e sincronizadas.");
  }

  function handleAction(action) {
    switch (action) {
      case "new":
        openNew();
        break;
      case "viewCurrentDetail":
        if (editingId) showDetail(editingId);
        break;
      case "deleteCurrent": {
        const c = getCase(currentId);
        if (!c) break;
        if (
          !confirm(
            `Excluir definitivamente o sinistro ${c.protocol}? Esta ação não poderá ser desfeita.`
          )
        )
          break;
        db.cases = db.cases.filter((x) => x.id !== c.id);
        db.documents = db.documents.filter((x) => x.caseId !== c.id);
        db.payments = db.payments.filter((x) => x.caseId !== c.id);
        db.brokers = db.brokers.filter((x) => x.caseId !== c.id);
        db.activities = db.activities.filter((x) => x.caseId !== c.id);
        currentId = null;
        saveDB();
        renderAll();
        setView("sinistros");
        notify("Sinistro excluído.");
        break;
      }
      case "exportExcel":
        exportDashboardExcel();
        break;
      case "exportIndicatorsExcel":
        exportIndicatorsExcel();
        break;
      case "exportDashboardPpt":
        exportDashboardPpt();
        break;
      case "exportSinistrosPpt":
        exportSinistrosPpt();
        break;
      case "exportIndicatorsPpt":
        exportIndicatorsPpt();
        break;
      case "exportContasOcPpt":
        exportContasOcPpt();
        break;
      case "exportPoliciesExcel":
        exportPoliciesExcel();
        break;
      case "exportContasOcExcel":
        exportContasOcExcel();
        break;
      case "newContaOc":
        newContaOc();
        break;
      case "viewOcAlertHistory":
        openOcAlertHistoryModal();
        break;
      case "saveLegalDocs": {
        const c = getCase($("#legalCase").value);
        if (c) {
          c.legalDocs = {};
          $$("[data-legaldoc]").forEach((x) => (c.legalDocs[x.dataset.legaldoc] = x.checked));
          c.flows ||= { broker: {}, legal: {}, negotiations: [], internal: {} };
          c.flows.legal = {
            ...(c.flows.legal || {}),
            docs: c.legalDocs,
            updatedAt: new Date().toISOString(),
          };
          logActivity(c.id, "Documentos jurídicos atualizados", "Checklist jurídico salvo");
          saveDB();
          renderLegal();
          notify("Checklist jurídico salvo.");
        }
        break;
      }
      case "copyFolderForm": {
        const d = formData();
        copyText(folderNameFor(d));
        break;
      }
      case "copyWhatsAppForm": {
        const d = formData();
        d.protocol = d.protocol || "[PROTOCOLO]";
        copyText(whatsappText(d));
        break;
      }
      case "copyFolder": {
        const c = getCase(currentId);
        if (c) copyText(c.folderName || folderNameFor(c));
        break;
      }
      case "recordMovement": {
        const c = getCase(currentId);
        if (!c) break;
        const detail = prompt("Descreva a movimentação:");
        if (detail && detail.trim()) {
          const responsible = prompt("Responsável (opcional):") || "";
          logActivity(c.id, "Movimentação registrada", detail.trim(), responsible);
          saveDB();
          showDetail(c.id);
          notify("Movimentação registrada.");
        }
        break;
      }
      case "editBrokerFlow":
        openFlowForm("broker");
        break;
      case "editLegalFlow":
        openFlowForm("legal");
        break;
      case "addNegotiation":
        openFlowForm("negotiation");
        break;
      case "editCurrent":
        editCase(currentId);
        break;
      case "whatsapp": {
        const c = getCase(currentId);
        if (c) openTextModal("Comunicado interno — WhatsApp", whatsappText(c));
        break;
      }
      case "folder": {
        const c = getCase(currentId);
        if (c) openTextModal("Estrutura de pastas sugerida", folderStructure(c));
        break;
      }
      case "saveDraft":
        saveCase(null, true);
        break;
      case "export":
      case "backup":
        backup();
        break;
      case "csv":
        exportCSV();
        break;
      case "demo":
        demoData();
        break;
      case "dismissDemo":
        db.settings.demoDismissed = true;
        saveDB();
        $("#demoBanner")?.classList.add("hidden");
        break;
      case "clearDemo":
        if (confirm("Remover todos os registros fictícios DEMO?")) {
          const ids = db.cases.filter((c) => c.demo).map((c) => c.id);
          db.cases = db.cases.filter((c) => !c.demo);
          db.activities = db.activities.filter((a) => !ids.includes(a.caseId));
          saveDB();
          renderAll();
          notify("Registros DEMO removidos.");
        }
        break;
      case "clearAll":
        if (confirm("ATENÇÃO: apagar todos os dados locais? Exporte um backup antes.")) {
          db = emptyDB();
          saveDB();
          renderAll();
          setView("dashboard");
          notify("Base local limpa.");
        }
        break;
      case "newPolicy":
        newPolicy();
        break;
      case "closeModal":
        closeModal();
        break;
    }
  }

  // ==================== EVENT LISTENERS GLOBAIS ====================
  document.addEventListener("click", (e) => {
    const editOcButton = e.target.closest("[data-edit-oc-note]");
    if (editOcButton) {
      e.preventDefault();
      e.stopPropagation();
      editContaOc(editOcButton.dataset.editOcNote);
      return;
    }
    const deleteOcButton = e.target.closest("[data-delete-oc-note]");
    if (deleteOcButton) {
      e.preventDefault();
      e.stopPropagation();
      const id = deleteOcButton.dataset.deleteOcNote;
      const note = db.contasOC.find(n => String(n.id) === String(id));
      if (!note) return notify("Nota fiscal não encontrada.");
      if (!confirm(`Excluir definitivamente a Nota Fiscal ${note.noteNumber} — ${note.supplier}? Esta ação não poderá ser desfeita.`)) return;
      db.contasOC = db.contasOC.filter(n => String(n.id) !== String(id));
      expandedOcNotes.delete(String(id));
      saveDB();
      renderContasOc();
      renderDashboard();
      notify("Nota fiscal OC excluída.");
      return;
    }
    const toggleOc = e.target.closest("[data-toggle-oc-note]");
    if (toggleOc) {
      const id = toggleOc.dataset.toggleOcNote;
      if (expandedOcNotes.has(id)) expandedOcNotes.delete(id);
      else expandedOcNotes.add(id);
      renderContasOc();
      return;
    }

    const editOc = e.target.closest("[data-edit-oc-note]");
    if (editOc) {
      editContaOc(editOc.dataset.editOcNote);
      return;
    }

    const delOc = e.target.closest("[data-delete-oc-note]");
    if (delOc) {
      const id = String(delOc.dataset.deleteOcNote);
      const note = db.contasOC.find((n) => String(n.id) === id);
      if (note && confirm(`Deseja realmente excluir a Nota Fiscal OC ${note.noteNumber} (${note.supplier})? Esta ação não poderá ser desfeita.`)) {
        db.contasOC = db.contasOC.filter((n) => String(n.id) !== id);
        expandedOcNotes.delete(id);
        saveDB();
        checkOcThreeDayAlerts();
        renderContasOc();
        renderDashboard();
        notify("Nota Fiscal OC excluída com sucesso.");
      }
      return;
    }

    const caseRow = e.target.closest("[data-edit-case]");
    if (caseRow && !e.target.closest("select,button,input,label,.drag-grip")) {
      editCase(caseRow.dataset.editCase);
      return;
    }

    const renameStage = e.target.closest("[data-rename-stage]");
    if (renameStage) {
      const oldName = renameStage.dataset.renameStage;
      const next = prompt("Novo nome para o nicho:", oldName);
      if (next && next.trim() && next.trim() !== oldName) {
        const name = next.trim();
        BOARD_STAGES = BOARD_STAGES.map((x) => (x === oldName ? name : x));
        db.settings.boardStageOrder = BOARD_STAGES;
        db.settings.hiddenBoardStages = (db.settings.hiddenBoardStages || []).map((x) =>
          x === oldName ? name : x
        );
        db.cases.forEach((c) => {
          if (c.boardStage === oldName) c.boardStage = name;
        });
        saveDB();
        populateYearSelects();
        renderCases();
        notify("Nicho renomeado.");
      }
      return;
    }

    const hide = e.target.closest("[data-hide-stage]");
    if (hide) {
      db.settings.hiddenBoardStages = [
        ...new Set([...(db.settings.hiddenBoardStages || []), hide.dataset.hideStage]),
      ];
      saveDB();
      renderCases();
      return;
    }

    const show = e.target.closest("[data-show-stage]");
    if (show) {
      db.settings.hiddenBoardStages = (db.settings.hiddenBoardStages || []).filter(
        (x) => x !== show.dataset.showStage
      );
      saveDB();
      renderCases();
      return;
    }

    const nav = e.target.closest("[data-view]");
    if (nav) {
      setView(nav.dataset.view);
      return;
    }

    const link = e.target.closest("[data-view-link]");
    if (link) {
      setView(link.dataset.viewLink);
      return;
    }

    const action = e.target.closest("[data-action]");
    if (action) {
      handleAction(action.dataset.action);
      return;
    }

    const open = e.target.closest("[data-open]");
    if (open) {
      showDetail(open.dataset.open);
      return;
    }

    const copy = e.target.closest("[data-copy]");
    if (copy) {
      copyText(decodeURIComponent(copy.dataset.copy));
      return;
    }

    const editPol = e.target.closest("[data-edit-policy]");
    if (editPol) {
      editPolicy(editPol.dataset.editPolicy);
      return;
    }

    const deletePolicy = e.target.closest("[data-delete-policy]");
    if (deletePolicy) {
      const id = deletePolicy.dataset.deletePolicy;
      const policy = db.policies.find((x) => x.id === id);
      if (
        policy &&
        confirm(
          `Excluir o seguro/apólice de ${policy.insurer}? Esta ação não poderá ser desfeita.`
        )
      ) {
        db.policies = db.policies.filter((x) => x.id !== id);
        saveDB();
        renderPolicies();
        notify("Seguro/apólice excluído.");
      }
      return;
    }

    const renew = e.target.closest("[data-renew-policy]");
    if (renew) {
      const p = db.policies.find((x) => x.id === renew.dataset.renewPolicy);
      if (p) {
        const amount = prompt("Informe o valor da renovação (R$):", money(p.value));
        if (amount === null) return;
        p.renewed = true;
        p.renewalAmount = parseMoney(amount);
        p.renewalDate = today();
        saveDB();
        renderPolicies();
        notify("Apólice marcada como renovada.");
      }
      return;
    }
  });

  // ==================== DRAG AND DROP (NICHOS E PROCESSOS EM CARDS E LISTA) ====================
  let draggedStage = null;
  let draggedCaseId = null;

  $("#caseGroups")?.addEventListener("dragstart", (e) => {
    const caseEl = e.target.closest("[data-drag-case]");
    if (caseEl) {
      draggedCaseId = caseEl.dataset.dragCase;
      draggedStage = null;
      caseEl.classList.add("is-dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", draggedCaseId);
      return;
    }

    const grip = e.target.closest(".lane-grip");
    const group = e.target.closest("[data-board-group]");
    if (grip && group) {
      draggedStage = group.dataset.boardGroup;
      draggedCaseId = null;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/stage", draggedStage);
    }
  });

  $("#caseGroups")?.addEventListener("dragend", () => {
    $$("[data-drag-case]").forEach((el) => {
      el.classList.remove("is-dragging", "drag-over");
    });
    $$("[data-board-group]").forEach((el) => el.classList.remove("lane-drag-over"));
    draggedCaseId = null;
    draggedStage = null;
  });

  $("#caseGroups")?.addEventListener("dragover", (e) => {
    const group = e.target.closest("[data-board-group]");
    if (!group) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";

    if (draggedStage && group.dataset.boardGroup !== draggedStage) {
      group.classList.add("lane-drag-over");
      return;
    }

    if (draggedCaseId) {
      $$("[data-board-group]").forEach((g) => g.classList.remove("lane-drag-over"));
      group.classList.add("lane-drag-over");
      const targetCard = e.target.closest("[data-drag-case]");
      $$("[data-drag-case]").forEach((el) => el.classList.remove("drag-over"));
      if (targetCard && targetCard.dataset.dragCase !== draggedCaseId) {
        targetCard.classList.add("drag-over");
      }
    }
  });

  $("#caseGroups")?.addEventListener("dragleave", (e) => {
    const group = e.target.closest("[data-board-group]");
    if (group && !group.contains(e.relatedTarget)) {
      group.classList.remove("lane-drag-over");
    }
  });

  $("#caseGroups")?.addEventListener("drop", (e) => {
    e.preventDefault();
    $$("[data-board-group]").forEach((g) => g.classList.remove("lane-drag-over"));
    $$("[data-drag-case]").forEach((el) => el.classList.remove("drag-over", "is-dragging"));

    // Reordenar nichos
    if (draggedStage) {
      const target = e.target.closest("[data-board-group]");
      if (target && target.dataset.boardGroup !== draggedStage) {
        const order = [...BOARD_STAGES];
        const from = order.indexOf(draggedStage);
        const to = order.indexOf(target.dataset.boardGroup);
        if (from >= 0 && to >= 0) {
          order.splice(from, 1);
          order.splice(to, 0, draggedStage);
          BOARD_STAGES = order;
          db.settings.boardStageOrder = order;
          saveDB();
          populateYearSelects();
          renderCases();
        }
      }
      draggedStage = null;
      return;
    }

    // Mover processo entre nichos ou reordenar no nicho (funciona em Cards e Lista)
    const id = e.dataTransfer.getData("text/plain") || draggedCaseId;
    const record = getCase(id);
    if (!record) return;

    const targetCard = e.target.closest("[data-drag-case]");
    const targetGroup = e.target.closest("[data-board-group]");
    const targetStage = targetGroup?.dataset.boardGroup;
    if (!targetStage) return;

    const prevStage = workflowGroup(record);
    record.boardStage = targetStage;
    record.updatedAt = new Date().toISOString();

    const ordered = [...(targetGroup.querySelectorAll("[data-drag-case]") || [])]
      .map((el) => el.dataset.dragCase)
      .filter((x) => x !== id);

    const insertAt = targetCard ? ordered.indexOf(targetCard.dataset.dragCase) : ordered.length;
    ordered.splice(insertAt < 0 ? ordered.length : insertAt, 0, id);

    ordered.forEach((caseId, idx) => {
      const item = getCase(caseId);
      if (item) {
        item.boardStage = targetStage;
        item.boardOrder = idx + 1;
      }
    });

    if (prevStage !== targetStage) {
      logActivity(
        record.id,
        "Nicho alterado (arrastar e soltar)",
        `${prevStage} → ${targetStage}`
      );
      notify(`Processo ${record.protocol} movido para "${targetStage}".`);
    }

    saveDB();
    renderCases();
    draggedCaseId = null;
  });

  // Alterações rápidas nos cards e parcelas OC
  $("#caseGroups")?.addEventListener("change", (e) => {
    const trackSelect = e.target.closest("[data-broker-track-case]");
    if (trackSelect) {
      const record = getCase(trackSelect.dataset.brokerTrackCase);
      if (!record) return;
      const previous = record.brokerTrack || "Não definido";
      record.brokerTrack = trackSelect.value;
      record.updatedAt = new Date().toISOString();
      logActivity(
        record.id,
        "Tipo de acompanhamento corretora atualizado",
        `${previous} → ${record.brokerTrack || "Não definido"}`
      );
      saveDB();
      notify("Tipo de acompanhamento atualizado.");
      return;
    }

    const select = e.target.closest("[data-status-case]");
    if (!select) return;
    const record = getCase(select.dataset.statusCase);
    if (!record) return;
    const previous = record.status || "Em andamento";
    const next = select.value;
    if (previous === next) return;
    record.status = next;
    if (next !== "Com a corretora") record.brokerTrack = "";
    record.updatedAt = new Date().toISOString();
    logActivity(record.id, "Situação alterada", `${previous} → ${next}`);
    saveDB();
    renderCases();
    notify("Situação do processo atualizada.");
  });

  // Edição individual de parcelas Contas OC
  $("#ocNotesList")?.addEventListener("change", (e) => {
    const statusSel = e.target.closest("[data-oc-inst-status]");
    if (statusSel) {
      const [noteId, instId] = statusSel.dataset.ocInstStatus.split(":");
      const note = db.contasOC.find((n) => String(n.id) === String(noteId));
      const inst = note?.installments.find((i) => String(i.id) === String(instId));
      if (!inst) return;
      inst.status = statusSel.value;
      if (inst.status === "Paga") {
        inst.paidDate = inst.paidDate || today();
      } else {
        inst.paidDate = "";
        inst.status = computeOcInstallmentStatus(inst);
      }
      note.updatedAt = new Date().toISOString();
      saveDB();
      checkOcThreeDayAlerts();
      renderContasOc();
      renderDashboard();
      notify(`Situação da parcela ${inst.number}/${note.installments.length} atualizada.`);
      return;
    }

    const paidDateInput = e.target.closest("[data-oc-inst-paiddate]");
    if (paidDateInput) {
      const [noteId, instId] = paidDateInput.dataset.ocInstPaiddate.split(":");
      const note = db.contasOC.find((n) => String(n.id) === String(noteId));
      const inst = note?.installments.find((i) => String(i.id) === String(instId));
      if (!inst) return;
      inst.paidDate = paidDateInput.value;
      note.updatedAt = new Date().toISOString();
      saveDB();
      renderContasOc();
      renderDashboard();
      notify("Data de pagamento atualizada.");
      return;
    }

    const dueInput = e.target.closest("[data-oc-inst-due]");
    if (dueInput) {
      const [noteId, instId] = dueInput.dataset.ocInstDue.split(":");
      const note = db.contasOC.find((n) => String(n.id) === String(noteId));
      const inst = note?.installments.find((i) => String(i.id) === String(instId));
      if (!inst) return;
      inst.dueDate = dueInput.value;
      if (inst.status !== "Paga" && inst.status !== "Aguardando confirmação") {
        inst.status = computeOcInstallmentStatus(inst);
      }
      note.updatedAt = new Date().toISOString();
      saveDB();
      checkOcThreeDayAlerts();
      renderContasOc();
      renderDashboard();
      notify("Data de vencimento atualizada.");
      return;
    }

    const amountInput = e.target.closest("[data-oc-inst-amount]");
    if (amountInput) {
      const [noteId, instId] = amountInput.dataset.ocInstAmount.split(":");
      const note = db.contasOC.find((n) => String(n.id) === String(noteId));
      const instIdx = note?.installments.findIndex((i) => String(i.id) === String(instId));
      if (!note || instIdx < 0) return;

      const newAmount = parseMoney(amountInput.value);
      const totalCents = Math.round(parseMoney(note.totalValue) * 100);
      const editedCents = Math.round(newAmount * 100);

      if (editedCents < 0 || editedCents > totalCents) {
        notify("O valor da parcela não pode ser negativo nem maior que o total da nota.");
        renderContasOc();
        return;
      }

      note.installments[instIdx].amount = Number((editedCents / 100).toFixed(2));

      // Ajusta automaticamente as demais parcelas para manter a soma exata igual ao valor total da nota
      const otherIndexes = note.installments
        .map((_, idx) => idx)
        .filter((idx) => idx !== instIdx);

      if (otherIndexes.length > 0) {
        const remainingCents = totalCents - editedCents;
        const distributed = splitInstallmentsFirstWeighted(
          remainingCents / 100,
          otherIndexes.length
        );
        otherIndexes.forEach((idx, pos) => {
          note.installments[idx].amount = distributed[pos];
        });
      }

      note.updatedAt = new Date().toISOString();
      saveDB();
      renderContasOc();
      notify("Valor da parcela atualizado e saldo redistribuído.");
    }
  });

  // Alternar Cards / Lista
  document.querySelectorAll("[data-case-view]").forEach((btn) =>
    btn.addEventListener("click", () => {
      db.settings.caseView = btn.dataset.caseView;
      saveDB();
      renderCases();
    })
  );

  // Alerta de processos com revisão atrasada ou para hoje
  function reviewDueCases() {
    const todayISO = today();
    const due = db.cases.filter(
      (c) => c.nextReviewDate && c.nextReviewDate <= todayISO && c.status !== "Finalizado"
    );
    if (!due.length) return;
    const late = due.filter((c) => c.nextReviewDate < todayISO);
    const todayDue = due.filter((c) => c.nextReviewDate === todayISO);
    const msg = [];
    if (late.length) msg.push(`${late.length} processo(s) atrasado(s)`);
    if (todayDue.length) msg.push(`${todayDue.length} processo(s) com revisão para hoje`);
    setTimeout(() => {
      if (confirm(`Acompanhamento de sinistros: ${msg.join(" e ")}. Deseja revisar agora?`)) {
        setView("sinistros");
        if ($("#caseSearch")) $("#caseSearch").value = "";
        renderCases();
      }
    }, 500);
  }


  // Importação assistida de dados de documento (PDF/DOCX/TXT/CSV)
  async function extractCaseDocument(file) {
    const status = $("#caseDocumentStatus");
    if (!file) return;
    if (status) status.textContent = "Lendo documento...";
    try {
      let content = "";
      const ext = (file.name.split(".").pop() || "").toLowerCase();
      if (["txt", "csv"].includes(ext)) {
        content = await file.text();
      } else if (ext === "pdf") {
        if (!window.pdfjsLib) throw new Error("Leitor de PDF não carregado. Atualize a página e tente novamente.");
        const bytes = new Uint8Array(await file.arrayBuffer());
        const pdf = await window.pdfjsLib.getDocument({ data: bytes }).promise;
        for (let p = 1; p <= pdf.numPages; p++) {
          const page = await pdf.getPage(p);
          const text = await page.getTextContent();
          content += text.items.map(x => x.str).join(" ") + "\n";
        }
      } else if (ext === "docx") {
        if (!window.mammoth) throw new Error("Leitor DOCX não carregado. Atualize a página e tente novamente.");
        const result = await window.mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
        content = result.value || "";
      } else {
        throw new Error("Formato não suportado. Use PDF, DOCX, TXT ou CSV.");
      }
      const normalized = content.replace(/\s+/g, " ");
      const patterns = [
        { key: "plate", labels: "placa(?: do (?:cavalo|ve[ií]culo))?|cavalo", regex: /(?:placa(?:\s+do\s+(?:cavalo|ve[ií]culo))?|cavalo)\s*[:\-]\s*([A-Z0-9-]{7,8})/i },
        { key: "driver", labels: "motorista|condutor", regex: /(?:motorista|condutor)\s*[:\-]\s*([A-ZÀ-Ú][A-ZÀ-Ú\s.'-]{4,})/i },
        { key: "client", labels: "cliente|embarcador", regex: /(?:cliente|embarcador)\s*[:\-]\s*([A-ZÀ-Ú0-9][A-ZÀ-Ú0-9\s.'&-]{2,})/i },
        { key: "cargo", labels: "carga|mercadoria|produto", regex: /(?:carga|mercadoria|produto)\s*[:\-]\s*([A-ZÀ-Ú0-9][A-ZÀ-Ú0-9\s.,/&-]{2,})/i }
      ];
      let found = 0;
      for (const item of patterns) {
        const match = normalized.match(item.regex);
        const field = document.querySelector(`#caseForm [name="${item.key}"]`);
        if (match && field && match[1]) {
          field.value = match[1].trim().split(/\s{2,}/)[0].slice(0, item.key === "driver" ? 100 : 80);
          field.dispatchEvent(new Event("input", { bubbles: true }));
          found++;
        }
      }
      if (status) status.textContent = found
        ? `${found} campo(s) preenchido(s). Confira as informações antes de salvar.`
        : "Documento lido, mas não encontrei os campos automaticamente. Confira o formato e preencha manualmente.";
    } catch (err) {
      if (status) status.textContent = err.message || "Não foi possível ler o documento.";
    }
  }
  $("#caseDataDocument")?.addEventListener("change", e => extractCaseDocument(e.target.files?.[0]));

  $("#caseForm")?.addEventListener("submit", saveCase);
  $("#caseStatusField")?.addEventListener("change", toggleBrokerTrackVisibility);
  $("#hasThird")?.addEventListener("change", toggleThird);
  $("#thirdCount")?.addEventListener("change", () =>
    renderThirdPartyCards(readThirdPartyCards())
  );

  // Sincronização em tempo real do título quando editar Seguradora ou Protocolo da seguradora
  ["#caseInsurerField", "#caseInsurerProtocolField"].forEach((sel) => {
    $(sel)?.addEventListener("input", () => {
      if (!editingId) return;
      const proto = $("#protocolField")?.value.trim() || "";
      const ins = $("#caseInsurerField")?.value.trim() || "";
      const insProto = $("#caseInsurerProtocolField")?.value.trim() || "";
      $("#formTitle").innerHTML = `Editar sinistro ${esc(proto)}${
        insProto
          ? ` <span class="insurer-protocol-title">· PROTOCOLO SEGURADORA${ins ? ` (${esc(ins)})` : ""}: ${esc(insProto)}</span>`
          : ins
            ? ` <span class="insurer-protocol-title">· SEGURADORA: ${esc(ins)}</span>`
            : ""
      }`;
    });
  });

  const damageLabels = [
    "Avaria na carga",
    "Avaria no cavalo",
    "Avaria na carreta 1",
    "Avaria na carreta 2",
    "Avaria na carreta 3",
    "Avaria em terceiro",
    "Dano ambiental",
    "Dano corporal",
    "Dano material",
    "Dano social",
  ];
  if ($("#damageChecks")) {
    $("#damageChecks").innerHTML = damageLabels
      .map(
        (x, i) =>
          `<label class="check-item"><input type="checkbox" name="damage_${i}" value="${x}"><span>${x}</span></label>`
      )
      .join("");
  }

  // Filtros Sinistros
  ["caseSearch", "natureFilter", "monthFilter", "yearFilter"].forEach(
    (id) => {
      const el = $("#" + id);
      if (el) {
        el.addEventListener("input", renderCases);
        el.addEventListener("change", renderCases);
      }
    }
  );

  // Filtros Dashboard
  ["dashboardMonthFilter", "dashboardYearFilter"].forEach((id) => {
    const el = $("#" + id);
    if (el) el.addEventListener("change", renderDashboard);
  });

  // Filtros Contas OC
  [
    "ocSearch",
    "ocFilterNumber",
    "ocFilterSupplier",
    "ocFilterDoc",
    "ocFilterCompany",
    "ocFilterCostCenter",
    "ocFilterStatus",
    "ocFilterMonth",
    "ocFilterYear",
    "ocFilterDueDate",
  ].forEach((id) => {
    const el = $("#" + id);
    if (el) {
      el.addEventListener("input", renderContasOc);
      el.addEventListener("change", renderContasOc);
    }
  });

  document.addEventListener(
    "blur",
    (e) => {
      const field = e.target;
      if (
        field.matches(
          '#deductionAmount, #policyForm input[name="value"], #policyForm input[name="paid2026"], #contaOcForm input[name="totalValue"]'
        )
      ) {
        const amount = parseMoney(field.value);
        field.value = amount ? money(amount) : "R$ 0,00";
      }
    },
    true
  );

  $("#caseForm")?.addEventListener("input", updateCommunicationPreview);
  $("#caseForm")?.addEventListener("change", updateCommunicationPreview);

  $("#globalSearch")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      setView("sinistros");
      $("#caseSearch").value = e.target.value;
      renderCases();
    }
  });
  $("#globalSearch")?.addEventListener("input", (e) => {
    if ($(".page.active")?.id === "view-sinistros") {
      $("#caseSearch").value = e.target.value;
      renderCases();
    }
  });

  $("#lookupAddress")?.addEventListener("click", async () => {
    const lat = $("#latitudeField").value.trim();
    const lon = $("#longitudeField").value.trim();
    if (!lat || !lon || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) {
      notify("Informe latitude e longitude válidas.");
      return;
    }
    const btn = $("#lookupAddress");
    btn.disabled = true;
    btn.textContent = "Buscando endereço...";
    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
        lat
      )}&lon=${encodeURIComponent(lon)}&accept-language=pt-BR`;
      const r = await fetch(url, { headers: { Accept: "application/json" } });
      if (!r.ok) throw Error("Falha na consulta");
      const data = await r.json();
      if (!data.display_name) throw Error("Endereço não localizado");
      $("#locationField").value = data.display_name;
      const a = data.address || {};
      if (a.city || a.town || a.village) {
        $('#caseForm [name="city"]').value = a.city || a.town || a.village;
      }
      if (a.state) $('#caseForm [name="state"]').value = a.state;
      notify("Endereço sugerido preenchido. Confira e edite se necessário.");
    } catch (err) {
      notify("Não foi possível consultar o endereço. Preencha manualmente.");
    } finally {
      btn.disabled = false;
      btn.textContent = "⌖ Buscar endereço pelas coordenadas";
    }
  });

  $("#legalCase")?.addEventListener("change", renderLegal);
  ["indicatorMonth", "indicatorYear"].forEach((id) =>
    $("#" + id)?.addEventListener("change", renderIndicators)
  );
  $("#restoreFile")?.addEventListener("change", (e) => {
    if (e.target.files[0]) importBackup(e.target.files[0]);
  });

  function parseVigenciaRange(value) {
    const matches = String(value || "").match(/(\d{1,2}\/\d{1,2}\/\d{4})/g);
    if (!matches || matches.length < 2) return null;
    const toISO = (raw) => {
      const [day, month, year] = raw.split("/").map(Number);
      const d = new Date(year, month - 1, day);
      if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
      return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    };
    const startDate = toISO(matches[0]);
    const endDate = toISO(matches[1]);
    return startDate && endDate ? { startDate, endDate } : null;
  }

  document.addEventListener("input", (e) => {
    // Seguros / apólices
    if (e.target.closest("#policyForm") && e.target.name === "vigenciaText") {
      const range = parseVigenciaRange(e.target.value);
      if (range) {
        e.target.form.elements.startDate.value = range.startDate;
        e.target.form.elements.endDate.value = range.endDate;
      }
    }
    if (
      e.target.closest("#policyForm") &&
      (e.target.name === "value" || e.target.name === "installments")
    ) {
      const form = e.target.form;
      const total = parseMoney(form.elements.value.value);
      const count = Math.max(1, Math.floor(Number(form.elements.installments.value) || 1));
      const preview = form.querySelector("#policyInstallmentPreview");
      if (preview) {
        const parts = installmentBreakdown(total, count);
        preview.textContent =
          count === 1
            ? money(parts.first)
            : `${count}x (1ª ${money(parts.first)} / demais ${money(parts.regular)})`;
      }
    }

    // Contas OC — cálculo automático de quantidade e prévia de parcelas
    if (
      e.target.closest("#contaOcForm") &&
      ["paymentCondition", "totalValue", "issueDate"].includes(e.target.name)
    ) {
      const form = e.target.form;
      const cond = form.elements.paymentCondition.value;
      const total = parseMoney(form.elements.totalValue.value);
      const issue = form.elements.issueDate.value || today();
      const days = parsePaymentConditionDays(cond);
      const qty = Math.max(1, days.length || 1);
      if (form.elements.installmentCountPreview) {
        form.elements.installmentCountPreview.value = `${qty} parcela(s)`;
      }
      const out = form.querySelector("#ocInstallmentsPreviewText");
      if (out) {
        if (total > 0) {
          const insts = generateOcInstallments(issue, total, cond);
          out.textContent = insts
            .map((i) => `${i.number}/${qty} (${date(i.dueDate)}): ${money(i.amount)}`)
            .join(" | ");
        } else {
          out.textContent = "Informe o valor total e a condição de pagamento";
        }
      }
    }
  });

  document.addEventListener("submit", (e) => {
    if (e.target.id === "flowForm") {
      e.preventDefault();
      saveFlowForm(e.target);
      return;
    }

    if (e.target.id === "policyForm") {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(e.target));
      d.value = parseMoney(d.value);
      d.paid2026 = parseMoney(d.paid2026);
      d.installments = Math.max(1, Math.floor(Number(d.installments) || 1));
      d.number = (d.number || "").trim();
      d.vigencia = (d.vigenciaText || "").trim();
      d.renewed = d.renewed === "true";
      delete d.vigenciaText;

      const editId = e.target.dataset.editId;
      if (editId) {
        const existing = db.policies.find((p) => p.id === editId);
        if (existing) Object.assign(existing, d);
      } else {
        d.id = uid();
        db.policies.push(d);
      }
      saveDB();
      closeModal();
      renderPolicies();
      renderDashboard();
      notify(editId ? "Seguro/apólice atualizado." : "Apólice cadastrada.");
      return;
    }

    if (e.target.id === "contaOcForm") {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(e.target));
      const noteNumber = String(d.noteNumber || "").trim();
      const supplier = String(d.supplier || "").trim();
      const supplierDoc = String(d.supplierDoc || "").trim();
      const issueDate = d.issueDate || today();
      const paymentCondition = String(d.paymentCondition || "").trim();
      const totalValue = parseMoney(d.totalValue);

      if (!noteNumber || !supplier || !supplierDoc || !paymentCondition || totalValue <= 0) {
        notify("Preencha todos os campos obrigatórios e informe um valor total maior que zero.");
        return;
      }

      const days = parsePaymentConditionDays(paymentCondition);
      if (!days.length) {
        notify("Informe uma condição de pagamento válida em dias (ex.: 03 ou 03/20/27).");
        return;
      }

      const editId = e.target.dataset.editId ? String(e.target.dataset.editId) : "";
      if (editId) {
        const existing = db.contasOC.find((n) => String(n.id) === editId);
        if (existing) {
          const condChanged = existing.paymentCondition !== paymentCondition;
          const issueChanged = existing.issueDate !== issueDate;
          const totalChanged = Math.abs(parseMoney(existing.totalValue) - totalValue) > 0.001;

          existing.noteNumber = noteNumber;
          existing.company = d.company || "Buzin";
          existing.supplier = supplier;
          existing.supplierDoc = supplierDoc;
          existing.issueDate = issueDate;
          existing.paymentCondition = paymentCondition;
          existing.totalValue = totalValue;
          existing.costCenter = d.costCenter || "LBM";
          existing.notes = String(d.notes || "").trim();
          existing.boletoStatus = normalizeBoletoStatus(d.boletoStatus);
          existing.updatedAt = new Date().toISOString();

          if (condChanged || issueChanged || totalChanged || !Array.isArray(existing.installments) || !existing.installments.length) {
            existing.installments = generateOcInstallments(issueDate, totalValue, paymentCondition);
            existing.installmentCount = existing.installments.length;
          }
        }
      } else {
        const installments = generateOcInstallments(issueDate, totalValue, paymentCondition);
        const newNote = {
          id: uid(),
          noteNumber,
          company: d.company || "Buzin",
          supplier,
          supplierDoc,
          issueDate,
          paymentCondition,
          totalValue,
          installmentCount: installments.length,
          costCenter: d.costCenter || "LBM",
          notes: String(d.notes || "").trim(),
          boletoStatus: normalizeBoletoStatus(d.boletoStatus),
          installments,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        db.contasOC.unshift(newNote);
        expandedOcNotes.add(newNote.id);
      }

      saveDB();
      closeModal();
      checkOcThreeDayAlerts();
      renderContasOc();
      renderDashboard();
      notify(editId ? "Nota Fiscal OC atualizada." : "Nota Fiscal OC cadastrada com parcelas geradas.");
    }
  });

  function toggleTheme() {
    document.body.classList.toggle("dark");
    db.settings.theme = document.body.classList.contains("dark") ? "dark" : "light";
    saveDB();
  }

  $("#themeToggle")?.addEventListener("click", toggleTheme);
  $("#quickTheme")?.addEventListener("click", toggleTheme);
  $("#mobileMenu")?.addEventListener("click", () => $("#sidebar")?.classList.toggle("open"));

  if ($("#todayLabel")) {
    $("#todayLabel").textContent = new Date().toLocaleDateString("pt-BR", {
      weekday: "long",
      day: "2-digit",
      month: "long",
      year: "numeric",
    });
  }

  // ==================== API PARA ROBÔ E SINCRONIZAÇÃO ====================
  window.CentralAPI = Object.freeze({
    exportarDados: () => structuredClone(db),
    importarBackup: (data, modo) => aplicarBackup(data, modo),
    // Dados vindos da nuvem: atualiza a tela sem disparar "central:salvo" (evita laço).
    receberDaNuvem(data) {
      db = normalizarDados(data);
      localStorage.setItem(DB_KEY, JSON.stringify(db));
      renderAll();
    },
    listarParcelasAbertas: () =>
      db.contasOC.flatMap((n) =>
        (n.installments || [])
          .filter((i) => i.status !== "Paga")
          .map((i) => ({ notaId: n.id, nota: n.noteNumber, documento: n.supplierDoc, fornecedor: n.supplier, parcelaId: i.id, parcela: i.number, valor: i.amount, vencimento: i.dueDate }))
      ),
    registrarBaixa({ notaId, parcelaId, valor, dataPagamento }) {
      const note = db.contasOC.find((n) => String(n.id) === String(notaId));
      const inst = note?.installments.find((i) => String(i.id) === String(parcelaId));
      if (!inst) return { ok: false, erro: "Parcela não encontrada" };
      if (inst.status === "Paga") return { ok: true, jaEstavaPaga: true };
      if (Math.abs(parseMoney(valor) - parseMoney(inst.amount)) > 0.001) return { ok: false, erro: "Valor divergente" };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dataPagamento || "")) return { ok: false, erro: "Data deve ser AAAA-MM-DD" };
      inst.status = "Paga";
      inst.paidDate = dataPagamento;
      note.updatedAt = new Date().toISOString();
      const salvo = saveDB();
      renderAll();
      return { ok: salvo };
    },
  });

  if (db.settings.theme === "dark") document.body.classList.add("dark");

  const excel = $('#view-sinistros [data-action="exportExcel"]');
  if (excel && !$('[data-action="exportSinistrosPpt"]'))
    excel.insertAdjacentHTML("beforebegin", '<button type="button" class="outline-btn" data-action="exportSinistrosPpt">↓ Apresentação PPT</button>');

  renderAll();
  reviewDueCases();
  updateCommunicationPreview();
  setView("dashboard");
})();

// Gera .pptx real a partir dos slides montados em script.js
window.gerarPptx = async function (titulo, subtitulo, slides, arquivo) {
  const p = new PptxGenJS();
  p.layout = "LAYOUT_WIDE";
  const NAVY = "14243D", BLUE = "2563EB", GRAY = "64748B", LIGHT = "F1F5F9";
  const txt = (s, t, o) => s.addText(t, { isTextBox: true, margin: 0, fontFace: "Calibri", color: NAVY, ...o });
  const capa = p.addSlide();
  capa.background = { color: NAVY };
  capa.addShape("rect", { x: 0.8, y: 2.35, w: 1.2, h: 0.1, fill: { color: BLUE } });
  txt(capa, titulo, { x: 0.8, y: 2.7, w: 11.7, h: 1, fontSize: 40, bold: true, color: "FFFFFF" });
  txt(capa, subtitulo, { x: 0.8, y: 3.8, w: 11.7, h: 0.5, fontSize: 18, color: "CBD5E1" });
  txt(capa, "BUZIN / LBM · " + new Date().toLocaleDateString("pt-BR"), { x: 0.8, y: 6.5, w: 11.7, h: 0.4, fontSize: 13, color: "CBD5E1" });
  const novo = (t, sub) => {
    const s = p.addSlide();
    s.addShape("rect", { x: 0, y: 0, w: 13.333, h: 0.15, fill: { color: BLUE } });
    txt(s, t, { x: 0.6, y: 0.45, w: 12.1, h: 0.6, fontSize: 28, bold: true });
    txt(s, sub || "", { x: 0.6, y: 1.1, w: 12.1, h: 0.35, fontSize: 13, color: GRAY });
    txt(s, "Central de Gestão de Sinistros", { x: 0.6, y: 7, w: 8, h: 0.25, fontSize: 10, color: GRAY });
    return s;
  };
  for (const item of slides) {
    const doc = new DOMParser().parseFromString(item.content || "", "text/html");
    const cards = [...doc.querySelectorAll(".metric")].map((m) => [m.querySelector("strong")?.textContent || "0", m.querySelector("span")?.textContent || ""]);
    const linhas = [...doc.querySelectorAll("tr")].map((r) => [...r.children].map((c) => c.textContent.trim()));
    if (cards.length) {
      const s = novo(item.title, item.body);
      cards.forEach(([v, l], i) => {
        const x = 0.6 + (i % 3) * 4.11, y = 1.8 + Math.floor(i / 3) * 2.2;
        s.addShape("rect", { x, y, w: 3.85, h: 1.9, fill: { color: LIGHT } });
        txt(s, v, { x, y: y + 0.3, w: 3.85, h: 0.8, fontSize: v.length > 12 ? 28 : 40, bold: true, align: "center", color: BLUE });
        txt(s, l, { x: x + 0.15, y: y + 1.2, w: 3.55, h: 0.5, fontSize: 14, align: "center", color: GRAY });
      });
    }
    if (linhas.length) {
      const [cab, ...dados] = linhas;
      if (!dados.length) dados.push(cab.map((_, i) => (i ? "" : "Sem registros")));
      for (let i = 0; i < dados.length; i += 10) {
        const s = novo(item.title + (i ? " (continuação)" : ""), item.body);
        const rows = [
          cab.map((t) => ({ text: t, options: { bold: true, color: "FFFFFF", fill: { color: NAVY } } })),
          ...dados.slice(i, i + 10).map((r, n) => r.map((t) => ({ text: t.slice(0, 60), options: { fill: { color: n % 2 ? LIGHT : "FFFFFF" } } }))),
        ];
        s.addTable(rows, { x: 0.6, y: 1.65, w: 12.13, fontSize: 12, fontFace: "Calibri", color: NAVY, rowH: 0.42, valign: "middle", border: { pt: 0.5, color: "CBD5E1" } });
      }
    }
    if (!cards.length && !linhas.length) novo(item.title, item.body);
  }
  await p.writeFile({ fileName: arquivo });
};