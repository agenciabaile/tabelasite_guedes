// ---------- Parser ----------
// Ordem importa: testar "pro max" antes de "pro", e "e" por último (é só uma letra)
const VERSIONS = ["pro max", "pro", "plus", "air", "mini", "e"];

// ---------- Google Sheets ----------
// URL do Apps Script implantado como Web App. Veja apps-script-setup.md
// para o passo-a-passo de como gerar essa URL.
const APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbzWKtNIcwjg6kIQS4_QLNFLucMBMGWoTGROOgFA1gPii9xn55OdvHWz6Ln8OK1bf0FnTg/exec";

// ID da planilha e nome da aba de destino. Configure abaixo com os
// dados da planilha GUEDES CELL.
const SHEET_ID = "1F0sSXq3z-rk693lYpnoq9B10zOR3sLXRLh4fB5AIWZs";
const SHEET_TAB = "Página1";
const SHEET_HEADER = ["Categoria", "Subcategoria", "Marca", "Geração", "Versão", "GB", "Valor"];

// Remove emojis, símbolos, separadores visuais e o "iphone" quando aparecer
// como prefixo (ex: "iPhone 17 Pro — 256GB — R$7.250" → "17 Pro 256GB R$7.250")
function cleanLine(raw) {
  let s = raw
    // Remove emojis (surrogate pairs e variação selectors) e pictogramas
    .replace(/[\u{1F000}-\u{1FFFF}]/gu, " ")
    .replace(/[\u{2600}-\u{27BF}]/gu, " ")
    .replace(/[\u{2700}-\u{27BF}]/gu, " ")
    .replace(/[\u{FE0F}\u{200D}]/gu, "")
    // Símbolos/separadores comuns em listas (mas NÃO toca em hífen-solto,
    // porque pode ser parte de modelo. Troca por espaço.)
    .replace(/[━─—–]+/g, " ")
    .replace(/[•·●|]/g, " ")
    .replace(/[✅🎁🇺🇸🇧🇷🍏📱🛍️💎⭐️✨🔥™©®]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Remove prefixo "iphone" / "apple" (case-insensitive) — fica só "17 Pro 256GB R$7.250"
  s = s.replace(/^\s*(iphone|apple)\s+/i, "");
  return s;
}

// Extrai o primeiro valor monetário da linha em QUALQUER posição.
// Aceita: R$1550 / R$ 1.550 / R$1.550,00 / R$ 1234.56 / R$6.899 / 1550,00 / 1.550
function extractPrice(line) {
  // Padrão preferido: R$ seguido de número. Ordem das alternativas:
  //  1) com ponto de milhar: R$1.550 ou R$1.550,00 ou R$6.899
  //  2) com decimal (BR ou US): R$1234.56
  //  3) \d+ puro: R$1550
  // A ordem é importante pra evitar que \d+ engula só o primeiro dígito
  // antes do ponto de milhar.
  const rs = line.match(/R\$\s*(\d{1,3}(?:\.\d{3})+(?:,\d{2})?|\d+(?:[.,]\d{2})|\d+)/i);
  if (rs) {
    return parsePriceStr(rs[1]);
  }
  // Sem "R$" → número no fim da linha (formato brasileiro ou americano)
  const tail = line.match(/(\d{1,3}(?:\.\d{3})*,\d{2}|\d+(?:[.,]\d{2}))\s*$/);
  if (tail) return parsePriceStr(tail[1]);
  // Último fallback: número solto grande no fim (ex: "1500" sem vírgula)
  const tail2 = line.match(/(\d{3,5})\s*$/);
  if (tail2) return parseInt(tail2[1], 10);
  return null;
}

function parsePriceStr(s) {
  // "1.550,00" → 1550.00 ; "1550" → 1550 ; "1234.56" → 1234.56
  const cleaned = s.trim();
  if (/,\d{2}$/.test(cleaned)) {
    return parseFloat(cleaned.replace(/\./g, "").replace(",", "."));
  }
  if (/\.\d{2}$/.test(cleaned)) {
    return parseFloat(cleaned.replace(/,/g, ""));
  }
  return parseInt(cleaned.replace(/[^\d]/g, ""), 10);
}

function parseInput() {
  const raw = document.getElementById("input").value;
  const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

  const sections = [];
  let current = { title: null, items: [] };
  let pendingGen = null; // geração implícita vinda de "iPhone N" sem preço
  let pendingVersion = null; // versão implícita vinda de "iPhone N Plus/Pro/Air..." sem preço

  for (const rawLine of lines) {
    const line = cleanLine(rawLine);
    if (!line) continue;

    const price = extractPrice(line);
    const hasGB = /\b\d+\s*(gb|tb|g|t)\b/i.test(line);

    // 1) Linha COM preço → é item
    if (price !== null) {
      const item = parseLine(line, price);
      if (item) {
        if (!item.generation && pendingGen) item.generation = pendingGen;
        if (item.version === "—" && pendingVersion) item.version = pendingVersion;
        const { category, subcategory } = detectCategory(current.title);
        item.category = category;
        item.subcategory = subcategory;
        item.brand = detectBrand(item, current.title);
        current.items.push(item);
      }
      continue;
    }

    // 2) Linha SEM preço. Pode ser cabeçalho de modelo ("iPhone N Plus") ou seção.
    const modelHeader = line.match(
      /^(\d{1,2})\s*(pro\s*max|pro|plus|air|mini|e)?\s*$/i
    );
    if (modelHeader) {
      pendingGen = modelHeader[1];
      if (modelHeader[2]) {
        pendingVersion = modelHeader[2].trim().split(/\s+/).map(w =>
          w[0].toUpperCase() + w.slice(1).toLowerCase()
        ).join(" ");
        if (pendingVersion.toLowerCase() === "pro max") pendingVersion = "Pro Max";
      } else {
        pendingVersion = null;
      }
      continue;
    }

    // c) Linha com número + GB mas SEM preço → item incompleto, ignora
    if (hasGB) continue;

    // d) É um título de seção SÓ SE tiver palavra-chave de categoria.
    //    Títulos: "Seminovos", "LACRADOS", "Apple Novo lacrado",
    //    "Xiaomi Seminovos", "1 ano de garantia Apple",
    //    "TABELA DE VALORES IPHONE VITRINE", etc.
    //    Linhas como "Aparelho impecável" ou "Acompanha brindes"
    //    sozinhas NÃO viram seção.
    const lower = line.toLowerCase();
    const hasCategoryKw = /\b(seminov|novo|lacrad|usad|american|importad|oferta|black|estoque|apple|iphone|xiaomi|redmi|poco|vitrine)/.test(lower);
    // "1 ano de garantia Apple" também é uma boa heurística de seção
    const isMarketingLine = /^1\s*ano\s*(de\s*)?garantia(\s+apple)?$/i.test(line.trim());
    const isRealSection = hasCategoryKw || isMarketingLine;
    if (!isRealSection) {
      continue; // ignora marketing/sub-descrição
    }

    // e) Título de seção real
    if (current.items.length || current.title) sections.push(current);
    current = { title: line, items: [] };
    pendingGen = null;
    pendingVersion = null;
  }
  if (current.items.length || current.title) sections.push(current);

  // Helper de debug: window._test_getSections() retorna os items parseados.
  // Útil pra testar em Node, sem efeito na UI.
  window._test_lastSections = sections;
  renderPreview(sections);
}

function detectCategory(title) {
  if (!title) return { category: "—", subcategory: "—" };
  const t = title.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  let category;
  // 1) "Semi novo" / "Seminovo" / "Semi-novo" / "Americano" / "Usado" → Seminovo
  //    Testar ANTES de "novo" sozinho, senão "Semi novo" vira "Novo lacrado".
  if (/\bsemi[-\s]?novo\b/.test(t) || t.includes("american") || /\busado\b/.test(t)) {
    category = "Seminovo";
  }
  // 2) "Lacrado" / "Lacrados" / "Lacre" / "Garantia" / "Novo" → Novo lacrado
  else if (/\blacrad?o?s?\b/.test(t) || /\blacre\b/.test(t) || t.includes("garantia") || /\bnovo\b/.test(t)) {
    category = "Novo lacrado";
  }
  // 3) Senão, "Vitrine" sozinho → Seminovo (vitrine sem qualificador = usado em exposição)
  else if (t.includes("vitrine")) {
    category = "Seminovo";
  }
  // 4) Título não reconhecido
  else {
    return { category: title, subcategory: "—" };
  }
  // Subcategoria: tem "vitrine" no título? (independente da categoria)
  const subcategory = t.includes("vitrine") ? "Vitrine" : "—";
  return { category, subcategory };
}

// Detecta a marca do produto. Ordem de prioridade:
//  1) Título da seção (ex: "Apple Seminovos", "Xiaomi Lacrados")
//  2) Modelo/versão explícito (ex: "iPhone", "Redmi", "Poco")
//  3) Geração numérica entre 5-17 → iPhone (Apple); senão "—"
function detectBrand(item, sectionTitle) {
  if (sectionTitle) {
    const t = sectionTitle.toLowerCase();
    if (/\b(apple|iphone)\b/.test(t)) return "Apple";
    if (/\b(xiaomi|redmi|note|poco|mi)\b/.test(t)) return "Xiaomi";
  }
  const modelStr = ((item.model || "") + " " + (item.version || "")).toLowerCase();
  if (/\biphone|apple\b/.test(modelStr)) return "Apple";
  if (/\b(xiaomi|redmi|poco|mi)\b/.test(modelStr)) return "Xiaomi";
  const gen = parseInt(item.generation, 10);
  if (!isNaN(gen) && gen >= 5 && gen <= 17) return "Apple";
  return "—";
}

function parseLine(line, price) {
  // 1) Remove o preço (com ou sem "R$") da linha.
  //    Aceita: R$1550 / R$ 1.550 / R$1.550,00 / R$ 1234.56 / R$6.899 / 1550,00
  let rest = line
    .replace(/R\$\s*\d{1,3}(?:\.\d{3})+/g, " ")
    .replace(/R\$\s*\d+(?:[.,]\d{2})/g, " ")
    .replace(/R\$\s*\d+/g, " ")
    .replace(/\b\d+(?:[.,]\d{2})\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // 2) Versão "E" grudada na geração (ex: "17E") — extrai ANTES de
  //    consumir a geração, porque senão perde a pista.
  let version = "—";
  const stuckE = rest.match(/^(\d+)(e)\b/i);
  if (stuckE) {
    version = "E";
    rest = (stuckE[1] + " " + rest.slice(stuckE[0].length)).replace(/\s+/g, " ").trim();
  }

  // 3) Geração — primeiro token com 1-2 dígitos OU número logo após um
  //    prefixo de marca (redmi, xiaomi, poco, note, mi).
  //    "redmi note 12 128gb" → pulamos "redmi" e "note", pegamos "12".
  //    "13c 128gb" → "13c" é letra+dígitos, extrai "13".
  //    "poco x6 256gb" → pulamos "poco", pegamos "x6" (extrai "6").
  //    "iPhone 12" → "iPhone" é removido pelo cleanLine.
  let generation = null;
  const tokens = rest.split(/\s+/).filter(Boolean);
  const BRAND_PREFIXES = /^(redmi|xiaomi|poco|note|mi|apple|iphone)$/i;
  let i = 0;
  // Pula prefixos de marca
  while (i < tokens.length && BRAND_PREFIXES.test(tokens[i])) i++;
  // Agora procura o número
  while (i < tokens.length) {
    const t = tokens[i];
    if (/^\d{1,2}$/.test(t)) { generation = t; break; }
    const m = t.match(/^[a-z]?\d{1,2}[a-z]?$/i);
    if (m) {
      const d = t.match(/\d+/);
      if (d) { generation = d[0]; break; }
    }
    i++;
  }
  // Remove até e incluindo a geração
  if (generation) {
    let removeCount = i + 1;
    rest = tokens.slice(removeCount).join(" ");
  }

  // 4) Versão (pro max, pro, plus, air, mini, e) — exceto "e" já tratado
  const lower = rest.toLowerCase();
  for (const v of VERSIONS) {
    if (v === "e") continue; // já tratado acima
    const vEscaped = v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const vPattern = new RegExp(`(?:^|\\s)${vEscaped}(?=\\s|$)`, "i");
    if (vPattern.test(lower)) {
      version = v.split(" ").map(w => w[0].toUpperCase() + w.slice(1)).join(" ");
      rest = lower.replace(vPattern, " ").replace(/\s+/g, " ").trim();
      break;
    }
  }
  // Caso especial: "e" como token isolado (ex: "17 e 256GB")
  if (version === "—") {
    const tokenE = lower.match(/(?:^|\s)e(?=\s|$)/i);
    if (tokenE) {
      version = "E";
      rest = lower.replace(tokenE[0], " ").replace(/\s+/g, " ").trim();
    }
  }

  // 5) GB/TB — SOMENTE com unidade explícita (gb/tb/g/t)
  let gb = "—";
  const gbMatch = rest.match(/(\d+)\s*(tb|gb|t|g)\b/i);
  if (gbMatch) {
    const num = parseInt(gbMatch[1], 10);
    const unit = gbMatch[2].toLowerCase();
    if (unit === "t" || unit === "tb") gb = num + "TB";
    else gb = num + "GB";
    rest = rest.replace(gbMatch[0], " ").replace(/\s+/g, " ").trim();
  } else {
    // Sem unidade: número solto no fim pode ser GB (ex: "14 128 2300,00")
    const bareNum = rest.match(/\b(\d+)\s*$/);
    if (bareNum) {
      const n = parseInt(bareNum[1], 10);
      if (n >= 8 && n <= 2048) {
        gb = n + "GB";
        rest = rest.replace(bareNum[0], "").trim();
      }
    }
  }

  // Guarda o texto original completo como "model" (útil pra detectar marca)
  const model = line;

  return { generation, version, gb, price, model };
}

// ---------- Render ----------
// Ordem fixa das marcas (Apple primeiro, depois Xiaomi, depois "—")
const BRAND_ORDER = { "Apple": 1, "Xiaomi": 2, "—": 99 };

// Ordem fixa das versões (base → Plus → Pro → Pro Max → Air → e → Mini)
const VERSION_ORDER = {
  "—": 0, "Plus": 1, "Pro": 2, "Pro Max": 3, "Air": 4, "E": 5, "Mini": 6
};

// Ordem fixa das categorias (Novo lacrado antes de Seminovo)
const CATEGORY_ORDER = { "Novo lacrado": 1, "Seminovo": 2, "—": 99 };

function sortItems(items) {
  return [...items].sort((a, b) => {
    // 1) Categoria
    const catA = CATEGORY_ORDER[a.category] ?? 99;
    const catB = CATEGORY_ORDER[b.category] ?? 99;
    if (catA !== catB) return catA - catB;

    // 2) Marca
    const brandA = BRAND_ORDER[a.brand] ?? 99;
    const brandB = BRAND_ORDER[b.brand] ?? 99;
    if (brandA !== brandB) return brandA - brandB;

    // 3) Geração (numérico, mais antigo → mais novo; ausentes vão pro fim)
    const genA = parseInt(a.generation, 10);
    const genB = parseInt(b.generation, 10);
    const genAv = isNaN(genA) ? 999 : genA;
    const genBv = isNaN(genB) ? 999 : genB;
    if (genAv !== genBv) return genAv - genBv;

    // 4) Versão (ordem fixa)
    const verA = VERSION_ORDER[a.version] ?? 99;
    const verB = VERSION_ORDER[b.version] ?? 99;
    if (verA !== verB) return verA - verB;

    // 5) GB (numérico, menor → maior; ausentes vão pro fim)
    const gbA = parseInt(a.gb, 10);
    const gbB = parseInt(b.gb, 10);
    const gbAv = isNaN(gbA) ? 99999 : gbA;
    const gbBv = isNaN(gbB) ? 99999 : gbB;
    if (gbAv !== gbBv) return gbAv - gbBv;

    // 6) Valor (menor → maior, desempate final)
    return (a.price || 0) - (b.price || 0);
  });
}

function renderPreview(sections) {
  const preview = document.getElementById("preview-body");

  // Junta todos os items de todas as seções, depois ordena
  const allItems = sortItems(sections.flatMap(s => s.items));

  // Atualiza contador no header do painel
  const counter = document.querySelector("[data-preview-count]");
  if (counter) {
    counter.textContent = allItems.length === 1
      ? "1 item"
      : `${allItems.length} itens`;
  }

  if (!allItems.length) {
    preview.innerHTML = '<div class="empty">Nenhum item reconhecido. Verifique o formato.</div>';
    return;
  }

  let html = `<table>
    <thead>
      <tr>
        <th>Categoria</th>
        <th>Marca</th>
        <th>Geração</th>
        <th>Versão</th>
        <th>GB</th>
        <th>Valor</th>
      </tr>
    </thead>
    <tbody>`;

  for (const it of allItems) {
    const catClass = it.category === "Seminovo" ? "badge-seminovo"
                    : it.category === "Novo lacrado" ? "badge-lacrado"
                    : "badge-outro";
    const subClass = it.subcategory === "Vitrine" ? "badge-vitrine" : "";
    const brandClass = it.brand === "Apple" ? "badge-apple"
                     : it.brand === "Xiaomi" ? "badge-xiaomi"
                     : "badge-outro";
    const gen = it.generation || "—";
    const ver = it.version || "—";
    const gb = it.gb || "—";
    const subBadge = it.subcategory && it.subcategory !== "—"
      ? `<span class="badge ${subClass}">${escapeHtml(it.subcategory)}</span>`
      : "";
    html += `<tr>
      <td><span class="badge ${catClass}">${escapeHtml(it.category)}</span>${subBadge}</td>
      <td><span class="badge ${brandClass}">${escapeHtml(it.brand)}</span></td>
      <td>${escapeHtml(String(gen))}</td>
      <td>${escapeHtml(ver)}</td>
      <td>${escapeHtml(gb)}</td>
      <td>R$ ${formatPrice(it.price)}</td>
    </tr>`;
  }
  html += `</tbody></table>`;
  preview.innerHTML = html;
}

function formatPrice(n) {
  return n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ---------- Ações ----------
// Envia a tabela parseada para o Google Sheets via Apps Script.
// Lê de window._test_lastSections (populado por parseInput) e
// envia um POST com {sheetId, tabName, header, rows}.
async function sendToSheets() {
  // 1) Tem dados parseados?
  const sections = window._test_lastSections || [];
  const items = sections.flatMap(s => s.items);
  if (!items.length) { toast("Nada pra enviar — converta uma lista primeiro"); return; }

  // 2) URL configurada?
  if (!APPS_SCRIPT_URL || APPS_SCRIPT_URL === "COLE_A_URL_DO_APPS_SCRIPT_AQUI") {
    toast("Configure APPS_SCRIPT_URL no script.js");
    return;
  }

  // 3) Monta payload: rows = [[cat, brand, gen, ver, gb, val], ...]
  //    Usa formatPrice para o valor ficar no formato pt-BR (1234,56),
  //    igual ao que o usuário vê na tabela.
  const rows = items.map(it => [
    it.category || "—",
    it.subcategory || "—",
    it.brand || "—",
    it.generation || "—",
    it.version || "—",
    it.gb || "—",
    typeof it.price === "number" ? it.price.toFixed(2).replace(".", ",") : "0,00",
  ]);

  const payload = {
    // sheetId removido: o Apps Script desta versão usa a planilha ativa
    // à qual está vinculado (criado dentro da planilha GUEDES).
    tabName: SHEET_TAB,
    header: SHEET_HEADER,
    rows,
  };

  // 4) Envia. Botão fica desabilitado durante o request pra evitar
  //    duplo-clique. Toast de sucesso/erro conforme resposta.
  const btn = document.querySelector("[data-send-btn]");
  if (btn) btn.disabled = true;
  toast("Enviando...");

  try {
    const body = JSON.stringify(payload);
    const res = await fetch(APPS_SCRIPT_URL, {
      method: "POST",
      // text/plain evita preflight CORS (GAS Web App não responde
      // OPTIONS). O Apps Script lê e.postData.contents.
      headers: {
        "Content-Type": "text/plain;charset=utf-8",
        "Content-Length": String(body.length),
      },
      body,
    });
    const data = await res.json();
    if (data.ok) {
      toast(`Enviado! ${data.rowsWritten} linhas`);
    } else {
      toast(`Erro: ${data.error || "desconhecido"}`);
    }
  } catch (err) {
    toast(`Erro de rede: ${err.message}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function loadSample() {
  document.getElementById("input").value = `Apple Seminovos

11 64GB 0,00
11 128GB 0,00
11 pro 64GB 0,00
11 pro max 64GB 0,00
12 64GB 0,00
12 128Gb 0,00
12 pro 128gb 0,00
12 pro max 128gb 0,00
13 128gb 0,00
13 pro 128gb 0,00
13 pro max 128gb 0,00
14 128 0,00
14 pro 128 0,00
14 pro max 128 0,00
15 128gb 0,00
15 pro 128 0,00
15 pro max 0,00
16 128gb 0,00
16 pro 128 0,00
16 pro max 0,00

Apple Lacrados

14 128gb 0,00
15 128gb 0,00
16 128gb 0,00
17 256gb 0,00
17 air 256 0,00
17 e 256GB 0,00
17 pro 128gb 0,00
17 pro max 0,00

Xiaomi Seminovos

redmi note 12 128gb 0,00
redmi note 13 256gb 0,00
redmi 13c 128gb 0,00
poco x6 256gb 0,00
xiaomi 14 256gb 0,00

Xiaomi Lacrados

redmi note 13 256gb 0,00
redmi 14 pro 256gb 0,00
poco x7 pro 512gb 0,00
xiaomi 14 ultra 512gb 0,00`;
  parseInput();
}

function clearAll() {
  document.getElementById("input").value = "";
  document.getElementById("preview-body").innerHTML = '<div class="empty">Cole uma lista ao lado e clique em <b>Converter</b>.</div>';
  const counter = document.querySelector("[data-preview-count]");
  if (counter) counter.textContent = "0 itens";
}

function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  setTimeout(() => t.classList.remove("show"), 2000);
}

// Converte em tempo real enquanto digita
document.getElementById("input").addEventListener("input", () => {
  // Debounce simples
  clearTimeout(window._debounce);
  window._debounce = setTimeout(parseInput, 200);
});
