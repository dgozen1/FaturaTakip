const STORAGE_KEY_READINGS = "sayac_takip_readings_v2";
const STORAGE_KEY_TARIFFS = "sayac_takip_tariffs_v2";

// Varsayılan Tarih Aralıklı ve Çok Kademeli Tarifeler
const DEFAULT_TARIFFS = [
  {
    id: 1,
    type: "elektrik",
    startDate: "2024-01-01",
    endDate: "2029-12-31",
    prorate: "daily", // 30 güne oranla (240 kWh -> günde 8 kWh)
    tiers: [
      { min: 0, max: 240, price: 2.07 },
      { min: 240, max: null, price: 3.11 }
    ],
    extra: 0,
    taxRate: 20
  },
  {
    id: 2,
    type: "su",
    startDate: "2024-01-01",
    endDate: "2029-12-31",
    prorate: "daily", // 30 güne oranla (15 m3 -> günde 0.5 m3)
    tiers: [
      { min: 0, max: 15, price: 24.50 },
      { min: 15, max: null, price: 36.80 }
    ],
    extra: 6.20, // Atık su + ÇTV (TL / m3)
    taxRate: 10
  },
  {
    id: 3,
    type: "dogalgaz",
    startDate: "2024-01-01",
    endDate: "2029-12-31",
    prorate: "fixed", // Dönem içi sabit kademe (İstenirse daily seçilebilir)
    tiers: [
      { min: 0, max: 150, price: 8.65 },
      { min: 150, max: null, price: 9.85 }
    ],
    extra: 1.045, // Doğalgaz için düzeltme katsayısı (K)
    taxRate: 20
  }
];

const META = {
  elektrik: { title: "⚡ Elektrik Sayaç Okuma Ekle", label: "Elektrik", unit: "kWh" },
  su: { title: "💧 Su Sayaç Okuma Ekle", label: "Su", unit: "m³" },
  dogalgaz: { title: "🔥 Doğalgaz Sayaç Okuma Ekle", label: "Doğalgaz", unit: "m³" }
};

let currentTab = "elektrik";
let readings = JSON.parse(localStorage.getItem(STORAGE_KEY_READINGS)) || {
  elektrik: [],
  su: [],
  dogalgaz: []
};
let tariffs = JSON.parse(localStorage.getItem(STORAGE_KEY_TARIFFS)) || DEFAULT_TARIFFS;

// DOM Referansları
const tabButtons = document.querySelectorAll(".tab-btn");
const summarySection = document.getElementById("summarySection");
const entrySection = document.getElementById("entrySection");
const historySection = document.getElementById("historySection");
const reportSection = document.getElementById("reportSection");
const settingsSection = document.getElementById("settingsSection");

const readingDateInput = document.getElementById("readingDate");
const meterValueInput = document.getElementById("meterValue");
const readingNoteInput = document.getElementById("readingNote");
const isResetInput = document.getElementById("isReset");
const livePreview = document.getElementById("livePreview");

readingDateInput.valueAsDate = new Date();

// Sekme Kontrolü
tabButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    tabButtons.forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    currentTab = btn.dataset.tab;

    summarySection.classList.add("hidden");
    entrySection.classList.add("hidden");
    historySection.classList.add("hidden");
    reportSection.classList.add("hidden");
    settingsSection.classList.add("hidden");

    if (currentTab === "ayarlar") {
      settingsSection.classList.remove("hidden");
      initTariffBuilder();
      renderTariffList();
    } else if (currentTab === "rapor") {
      reportSection.classList.remove("hidden");
      renderReports();
    } else {
      summarySection.classList.remove("hidden");
      entrySection.classList.remove("hidden");
      historySection.classList.remove("hidden");
      updateUIForTab();
    }
  });
});

// İki tarih arasındaki günleri tarife dönemlerine böler ve kademeli hesaplar
function calculatePeriodCost(type, prevDateStr, currDateStr, totalConsumption) {
  if (totalConsumption <= 0) {
    return { totalCost: 0, breakdown: [] };
  }

  const startMs = new Date(prevDateStr + "T00:00:00").getTime();
  const endMs = new Date(currDateStr + "T00:00:00").getTime();
  const dayMs = 1000 * 60 * 60 * 24;
  const totalDays = Math.max(1, Math.round((endMs - startMs) / dayMs));

  const typeTariffs = tariffs
    .filter((t) => t.type === type)
    .sort((a, b) => a.startDate.localeCompare(b.startDate));

  // Gün bazında hangi tarifenin geçerli olduğunu eşleştir
  const buckets = new Map(); // tariffId -> { tariff, days }

  for (let i = 0; i < totalDays; i++) {
    const currentDayDate = new Date(startMs + i * dayMs).toISOString().slice(0, 10);
    let matched = typeTariffs.find(
      (t) => currentDayDate >= t.startDate && currentDayDate <= t.endDate
    );
    // Tam eşleşme yoksa en yakın önceki veya son tarifeyi al
    if (!matched && typeTariffs.length > 0) {
      const prior = typeTariffs.filter((t) => t.startDate <= currentDayDate);
      matched = prior.length > 0 ? prior[prior.length - 1] : typeTariffs[typeTariffs.length - 1];
    }

    const key = matched ? matched.id : "fallback";
    if (!buckets.has(key)) {
      buckets.set(key, { tariff: matched, days: 0 });
    }
    buckets.get(key).days += 1;
  }

  let grandTotal = 0;
  const breakdown = [];

  buckets.forEach(({ tariff, days }) => {
    const ratio = days / totalDays;
    const sliceConsumption = totalConsumption * ratio;

    if (!tariff) {
      breakdown.push(`${days} gün: Tanımlı tarife bulunamadı`);
      return;
    }

    // Doğalgazda düzeltme katsayısı (extra) tüketim hacmine uygulanır
    const effectiveConsumption =
      type === "dogalgaz" && tariff.extra > 0
        ? sliceConsumption * tariff.extra
        : sliceConsumption;

    // Kademe ölçekleme çarpanı (Günlük orantılıysa: dönem gün sayısı / 30)
    const scale = tariff.prorate === "daily" ? days / 30 : 1;

    let baseCost = 0;
    const tierDetails = [];
    const sortedTiers = [...tariff.tiers].sort((a, b) => a.min - b.min);

    if (type === "dogalgaz") {
      // Doğalgaz: Kademe aşıldığında TÜM tüketim geçerli üst kademe fiyatından hesaplanır
      let activeTier = sortedTiers[0];
      let activeTierIndex = 0;

      sortedTiers.forEach((tier, idx) => {
        const scaledMin = tier.min * scale;
        const scaledMax = tier.max !== null ? tier.max * scale : Infinity;
        if (effectiveConsumption > scaledMin && effectiveConsumption <= scaledMax) {
          activeTier = tier;
          activeTierIndex = idx;
        } else if (effectiveConsumption > scaledMax && idx === sortedTiers.length - 1) {
          activeTier = tier;
          activeTierIndex = idx;
        }
      });

      if (activeTier && effectiveConsumption > 0) {
        baseCost = effectiveConsumption * activeTier.price;
        tierDetails.push(
          `Üst Kademe (${activeTierIndex + 1}.Kademe - Tüm Tüketim): ${effectiveConsumption.toFixed(2)}×${activeTier.price}₺`
        );
      }
    } else {
      // Elektrik ve Su: Dilimli kademe hesaplama
      sortedTiers.forEach((tier, idx) => {
        const scaledMin = tier.min * scale;
        const scaledMax = tier.max !== null ? tier.max * scale : Infinity;

        if (effectiveConsumption > scaledMin) {
          const taxableUnits = Math.min(effectiveConsumption, scaledMax) - scaledMin;
          if (taxableUnits > 0) {
            const tierCost = taxableUnits * tier.price;
            baseCost += tierCost;
            tierDetails.push(
              `${idx + 1}.Kademe: ${taxableUnits.toFixed(2)}×${tier.price}₺`
            );
          }
        }
      });
    }

    // Su için atık su / ÇTV ekle
    if (type === "su" && tariff.extra > 0) {
      baseCost += sliceConsumption * tariff.extra;
    }
    // Elektrik için ek birim bedel varsa ekle
    if (type === "elektrik" && tariff.extra > 0) {
      baseCost += sliceConsumption * tariff.extra;
    }

    const finalSliceCost = baseCost * (1 + tariff.taxRate / 100);
    grandTotal += finalSliceCost;

    breakdown.push(
      `[${tariff.startDate.slice(5)}~${tariff.endDate.slice(5)} | ${days}g]: ${tierDetails.join(", ")} (+%${tariff.taxRate} vergi) = ${finalSliceCost.toFixed(2)}₺`
    );
  });

  return { totalCost: grandTotal, breakdown };
}

// Okumaları Kronolojik Sıralayıp Tüketim ve Değişim Yüzdelerini Hesapla
function getProcessedReadings(type) {
  const list = [...(readings[type] || [])].sort((a, b) => {
    if (a.date === b.date) return a.id - b.id;
    return a.date.localeCompare(b.date);
  });

  let prevDailyAvg = null;

  return list.map((item, idx) => {
    if (idx === 0 || item.isReset) {
      prevDailyAvg = null;
      return {
        ...item,
        prevDate: null,
        consumption: 0,
        days: 0,
        dailyAvg: 0,
        dailyCost: 0,
        cost: 0,
        breakdown: [],
        dailyChangePct: null,
        isInitial: true
      };
    }

    const prev = list[idx - 1];
    const consumption = Math.max(0, item.value - prev.value);
    const diffTime = Math.abs(new Date(item.date) - new Date(prev.date));
    const days = Math.max(1, Math.round(diffTime / (1000 * 60 * 60 * 24)));
    const dailyAvg = consumption / days;
    const { totalCost, breakdown } = calculatePeriodCost(type, prev.date, item.date, consumption);
    const dailyCost = totalCost / days;

    let dailyChangePct = null;
    if (prevDailyAvg !== null && prevDailyAvg > 0) {
      dailyChangePct = ((dailyAvg - prevDailyAvg) / prevDailyAvg) * 100;
    }
    prevDailyAvg = dailyAvg;

    return {
      ...item,
      prevDate: prev.date,
      consumption,
      days,
      dailyAvg,
      dailyCost,
      cost: totalCost,
      breakdown,
      dailyChangePct,
      isInitial: false
    };
  });
}

// Canlı Önizleme
function updateLivePreview() {
  const val = parseFloat(meterValueInput.value);
  const dateVal = readingDateInput.value;

  if (isNaN(val) || !dateVal || isResetInput.checked) {
    livePreview.classList.add("hidden");
    return;
  }

  const list = getProcessedReadings(currentTab);
  const previousRecords = list.filter((r) => r.date <= dateVal);

  if (previousRecords.length === 0) {
    livePreview.innerHTML = `ℹ️ Bu tarih için başlangıç endeksi olarak kaydedilecek.`;
    livePreview.classList.remove("hidden");
    return;
  }

  const prev = previousRecords[previousRecords.length - 1];
  if (val < prev.value) {
    livePreview.innerHTML = `⚠️ Girilen endeks (${val}), önceki endeksten (${prev.value}) küçük. Sayaç sıfırlandıysa aşağıdaki kutuyu işaretleyin.`;
    livePreview.classList.remove("hidden");
    return;
  }

  const consumption = val - prev.value;
  const diffTime = Math.abs(new Date(dateVal) - new Date(prev.date));
  const days = Math.max(1, Math.round(diffTime / (1000 * 60 * 60 * 24)));
  const { totalCost, breakdown } = calculatePeriodCost(currentTab, prev.date, dateVal, consumption);
  const unit = META[currentTab].unit;

  livePreview.innerHTML = `
    <strong>Ön İzleme (${days} günlük):</strong><br/>
    Tüketim: <strong>${consumption.toFixed(2)} ${unit}</strong> (Günlük: ${(consumption / days).toFixed(2)} ${unit})<br/>
    Tahmini Tutar: <strong>${totalCost.toFixed(2)} ₺</strong><br/>
    <small style="color:var(--text-muted)">${breakdown.join("<br/>")}</small>
  `;
  livePreview.classList.remove("hidden");
}

meterValueInput.addEventListener("input", updateLivePreview);
readingDateInput.addEventListener("change", updateLivePreview);
isResetInput.addEventListener("change", updateLivePreview);

// Okuma Kaydet
document.getElementById("readingForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const date = readingDateInput.value;
  const value = parseFloat(meterValueInput.value);
  const note = readingNoteInput.value.trim();
  const isReset = isResetInput.checked;

  if (!date || isNaN(value)) return;

  readings[currentTab].push({
    id: Date.now(),
    date,
    value,
    note,
    isReset
  });

  saveReadings();
  meterValueInput.value = "";
  readingNoteInput.value = "";
  isResetInput.checked = false;
  livePreview.classList.add("hidden");
  updateUIForTab();
});

function deleteReading(id) {
  if (!confirm("Bu sayaç kaydını silmek istediğinize emin misiniz?")) return;
  readings[currentTab] = readings[currentTab].filter((item) => item.id !== id);
  saveReadings();
  updateUIForTab();
}

function saveReadings() {
  localStorage.setItem(STORAGE_KEY_READINGS, JSON.stringify(readings));
}

function formatTrendBadge(pct) {
  if (pct === null || isNaN(pct)) return "";
  if (pct > 0.5) return `<span class="trend-up">▲ %${pct.toFixed(1)}</span>`;
  if (pct < -0.5) return `<span class="trend-down">▼ %${Math.abs(pct).toFixed(1)}</span>`;
  return `<span class="trend-neutral">▶ %0.0</span>`;
}

function updateUIForTab() {
  const meta = META[currentTab];
  document.getElementById("formTitle").textContent = meta.title;
  document.getElementById("inputUnitLabel").textContent = meta.unit;
  document.getElementById("statUnit").textContent = meta.unit;

  const processed = getProcessedReadings(currentTab);
  document.getElementById("recordCount").textContent = `${processed.length} Kayıt`;

  const validConsumptions = processed.filter((p) => !p.isInitial);
  if (validConsumptions.length > 0) {
    const last = validConsumptions[validConsumptions.length - 1];
    document.getElementById("statLastUsage").textContent = last.consumption.toFixed(2);
    document.getElementById("statLastCost").textContent = `${last.cost.toFixed(2)} ₺`;
    document.getElementById("statDailyAvg").textContent = `Günlük: ${last.dailyAvg.toFixed(2)} ${meta.unit} (${last.dailyCost.toFixed(2)} ₺/gün)`;
  } else {
    document.getElementById("statLastUsage").textContent = "0.00";
    document.getElementById("statLastCost").textContent = "0.00 ₺";
    document.getElementById("statDailyAvg").textContent = "Henüz tüketim farkı yok";
  }

  const historyList = document.getElementById("historyList");
  historyList.innerHTML = "";

  if (processed.length === 0) {
    historyList.innerHTML = `<p class="helper-text">Henüz kayıt girilmemiş. Yukarıdan ilk sayaç endeksini ekleyin.</p>`;
    return;
  }

  [...processed].reverse().forEach((item) => {
    const div = document.createElement("div");
    div.className = "history-item";
    div.innerHTML = `
      <div class="history-top">
        <span class="history-date">📅 ${item.date.split("-").reverse().join(".")}</span>
        <span class="history-cost">${item.isInitial ? "Başlangıç Endeksi" : item.cost.toFixed(2) + " ₺"}</span>
      </div>
      <div class="history-details">
        <span>Endeks: <strong>${item.value} ${meta.unit}</strong></span>
        <span>${item.isInitial ? "İlk Kayıt" : `Tüketim: +${item.consumption.toFixed(2)} ${meta.unit} (${item.days} gün)`}</span>
      </div>
      ${
        !item.isInitial
          ? `<div class="history-details">
              <span>Günlük: ${item.dailyAvg.toFixed(2)} ${meta.unit} (${item.dailyCost.toFixed(2)} ₺)</span>
              <span>Önceki Döneme Göre: ${formatTrendBadge(item.dailyChangePct)}</span>
            </div>
            <div class="tier-breakdown">${item.breakdown.join("<br/>")}</div>`
          : ""
      }
      ${item.note ? `<div class="history-note">📝 ${item.note}</div>` : ""}
      <button class="btn-delete" onclick="deleteReading(${item.id})">Sil</button>
    `;
    historyList.appendChild(div);
  });
}

// ==========================================
// KAPSAMLI RAPORLAMA MODÜLÜ
// ==========================================
document.getElementById("reportTypeSelect").addEventListener("change", renderReports);

function renderReports() {
  const selected = document.getElementById("reportTypeSelect").value;
  const kpiGrid = document.getElementById("reportKpiGrid");
  const chartContainer = document.getElementById("monthlyChartContainer");
  const tableContainer = document.getElementById("monthlyTableContainer");
  const trendList = document.getElementById("periodTrendList");

  const typesToAnalyze = selected === "tumu" ? ["elektrik", "su", "dogalgaz"] : [selected];
  const unitLabel = selected === "tumu" ? "₺" : META[selected].unit;

  const monthlyMap = {}; // "YYYY-MM" -> { usage, cost, days }
  let totalCostAll = 0;
  let totalUsageAll = 0;
  let totalDaysAll = 0;
  let allPeriods = [];

  typesToAnalyze.forEach((type) => {
    const processed = getProcessedReadings(type).filter((p) => !p.isInitial);
    processed.forEach((p) => {
      allPeriods.push({ ...p, type });
      totalCostAll += p.cost;
      totalUsageAll += p.consumption;
      if (selected !== "tumu") totalDaysAll += p.days;

      // Gün gün aylara dağıt
      const startMs = new Date(p.prevDate + "T00:00:00").getTime();
      const dayMs = 1000 * 60 * 60 * 24;
      const dailyU = p.consumption / p.days;
      const dailyC = p.cost / p.days;

      for (let i = 0; i < p.days; i++) {
        const ym = new Date(startMs + i * dayMs).toISOString().slice(0, 7);
        if (!monthlyMap[ym]) monthlyMap[ym] = { usage: 0, cost: 0, days: 0 };
        monthlyMap[ym].usage += dailyU;
        monthlyMap[ym].cost += dailyC;
        monthlyMap[ym].days += 1;
      }
    });
  });

  const months = Object.keys(monthlyMap).sort();

  const avgDailyCost = months.length > 0
    ? totalCostAll / months.reduce((acc, m) => acc + monthlyMap[m].days / (selected === "tumu" ? 3 : 1), 0)
    : 0;

  let peakMonth = "-";
  let peakVal = 0;
  months.forEach((m) => {
    const val = selected === "tumu" ? monthlyMap[m].cost : monthlyMap[m].usage;
    if (val > peakVal) {
      peakVal = val;
      peakMonth = m;
    }
  });

  kpiGrid.innerHTML = `
    <div class="kpi-box">
      <span class="stat-label">Toplam Kayıtlı Harcama</span>
      <strong class="stat-value">${totalCostAll.toFixed(2)} ₺</strong>
      <small class="stat-sub">${allPeriods.length} okuma dönemi</small>
    </div>
    <div class="kpi-box">
      <span class="stat-label">${selected === "tumu" ? "Ortalama Aylık Fatura" : "Toplam Tüketim"}</span>
      <strong class="stat-value">${
        selected === "tumu"
          ? (months.length ? (totalCostAll / months.length).toFixed(2) + " ₺" : "0.00 ₺")
          : totalUsageAll.toFixed(1) + " " + unitLabel
      }</strong>
      <small class="stat-sub">${
        selected !== "tumu" && totalDaysAll > 0
          ? `Günlük Ort: ${(totalUsageAll / totalDaysAll).toFixed(2)} ${unitLabel}`
          : "Tüm kaynaklar toplamı"
      }</small>
    </div>
    <div class="kpi-box">
      <span class="stat-label">En Yüksek Tüketim Ayı</span>
      <strong class="stat-value" style="font-size:1.05rem; color:var(--warning)">${peakMonth}</strong>
      <small class="stat-sub">${peakVal.toFixed(2)} ${unitLabel}</small>
    </div>
    <div class="kpi-box">
      <span class="stat-label">Günlük Ortalama Maliyet</span>
      <strong class="stat-value" style="font-size:1.05rem;">${
        selected !== "tumu" && totalDaysAll > 0
          ? (totalCostAll / totalDaysAll).toFixed(2)
          : avgDailyCost.toFixed(2)
      } ₺/gün</strong>
      <small class="stat-sub">Aylık ~${(
        (selected !== "tumu" && totalDaysAll > 0 ? totalCostAll / totalDaysAll : avgDailyCost) * 30
      ).toFixed(0)} ₺</small>
    </div>
  `;

  if (months.length === 0) {
    chartContainer.innerHTML = `<p class="helper-text">Rapor oluşturmak için en az 2 sayaç okuması girilmelidir.</p>`;
    tableContainer.innerHTML = "";
    trendList.innerHTML = "";
    return;
  }

  const maxBarValue = Math.max(
    ...months.map((m) => (selected === "tumu" ? monthlyMap[m].cost : monthlyMap[m].usage)),
    1
  );

  chartContainer.innerHTML = months
    .slice(-12)
    .map((m) => {
      const val = selected === "tumu" ? monthlyMap[m].cost : monthlyMap[m].usage;
      const pct = Math.min(100, (val / maxBarValue) * 100);
      return `
        <div class="bar-row">
          <span>${m}</span>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          <strong style="text-align:right">${val.toFixed(1)} ${unitLabel}</strong>
        </div>
      `;
    })
    .join("");

  let tableHtml = `
    <table>
      <thead>
        <tr>
          <th>Ay</th>
          ${selected !== "tumu" ? `<th>Tüketim (${unitLabel})</th><th>Günlük Ort.</th>` : ""}
          <th>Tutar (₺)</th>
          <th>Önceki Aya Göre</th>
        </tr>
      </thead>
      <tbody>
  `;

  months.forEach((m, idx) => {
    const curr = monthlyMap[m];
    let changeHtml = `<span class="trend-neutral">-</span>`;
    if (idx > 0) {
      const prev = monthlyMap[months[idx - 1]];
      const currMetric = selected === "tumu" ? curr.cost : curr.usage;
      const prevMetric = selected === "tumu" ? prev.cost : prev.usage;
      if (prevMetric > 0) {
        const diffPct = ((currMetric - prevMetric) / prevMetric) * 100;
        changeHtml = formatTrendBadge(diffPct);
      }
    }

    tableHtml += `
      <tr>
        <td><strong>${m}</strong></td>
        ${
          selected !== "tumu"
            ? `<td>${curr.usage.toFixed(2)}</td><td>${(curr.usage / curr.days).toFixed(2)}</td>`
            : ""
        }
        <td><strong>${curr.cost.toFixed(2)} ₺</strong></td>
        <td>${changeHtml}</td>
      </tr>
    `;
  });

  tableHtml += `</tbody></table>`;
  tableContainer.innerHTML = tableHtml;

  const sortedPeriods = [...allPeriods].sort((a, b) => b.date.localeCompare(a.date));
  trendList.innerHTML = sortedPeriods
    .map((p) => {
      const mInfo = META[p.type];
      return `
        <div class="history-item">
          <div class="history-top">
            <span class="history-date">${mInfo.label} (${p.prevDate.slice(5)} → ${p.date.slice(5)})</span>
            <span class="history-cost">${p.cost.toFixed(2)} ₺</span>
          </div>
          <div class="history-details">
            <span>Tüketim: <strong>${p.consumption.toFixed(2)} ${mInfo.unit}</strong> (${p.days} gün)</span>
            <span>Günlük: ${p.dailyAvg.toFixed(2)} ${mInfo.unit}/gün (${p.dailyCost.toFixed(2)} ₺/gün)</span>
          </div>
          <div class="history-details">
            <span>Önceki Döneme Göre Günlük Hız Değişimi:</span>
            <span>${formatTrendBadge(p.dailyChangePct)}</span>
          </div>
        </div>
      `;
    })
    .join("");
}

// ==========================================
// TARİH ARALIKLI TARİFE OLUŞTURUCU
// ==========================================
const tTypeSelect = document.getElementById("tType");
const tierRowsContainer = document.getElementById("tierRowsContainer");
const filterTariffType = document.getElementById("filterTariffType");

tTypeSelect.addEventListener("change", () => {
  const lbl = document.getElementById("extraFieldLabel");
  const extraInput = document.getElementById("tExtra");
  if (tTypeSelect.value === "dogalgaz") {
    lbl.textContent = "Düzeltme Katsayısı (K) (Örn: 1.045)";
    extraInput.value = "1.045";
  } else if (tTypeSelect.value === "su") {
    lbl.textContent = "Atık Su & ÇTV (TL / m³)";
    extraInput.value = "6.20";
  } else {
    lbl.textContent = "Ek Birim Bedel (TL / kWh)";
    extraInput.value = "0";
  }
});

function addTierRow(min = 0, max = "", price = "") {
  const row = document.createElement("div");
  row.className = "tier-row";
  row.innerHTML = `
    <input type="number" class="tier-min" step="0.01" placeholder="Alt Sınır" value="${min}" required />
    <input type="number" class="tier-max" step="0.01" placeholder="Üst (Boş=∞)" value="${max}" />
    <input type="number" class="tier-price" step="0.0001" placeholder="Fiyat (₺)" value="${price}" required />
    <button type="button" class="btn-remove-tier" onclick="this.parentElement.remove()">×</button>
  `;
  tierRowsContainer.appendChild(row);
}

document.getElementById("btnAddTier").addEventListener("click", () => {
  const maxInputs = tierRowsContainer.querySelectorAll(".tier-max");
  const lastMax = maxInputs.length > 0 ? maxInputs[maxInputs.length - 1].value : 0;
  addTierRow(lastMax || 0, "", "");
});

function initTariffBuilder() {
  tierRowsContainer.innerHTML = "";
  addTierRow(0, 240, "");
  addTierRow(240, "", "");
  document.getElementById("tStart").value = new Date().toISOString().slice(0, 10);
  document.getElementById("tEnd").value = "2029-12-31";
}

document.getElementById("tariffForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const type = tTypeSelect.value;
  const prorate = document.getElementById("tProrate").value;
  const startDate = document.getElementById("tStart").value;
  const endDate = document.getElementById("tEnd").value;
  const extra = parseFloat(document.getElementById("tExtra").value) || 0;
  const taxRate = parseFloat(document.getElementById("tTax").value) || 0;

  if (startDate > endDate) {
    alert("Başlangıç tarihi bitiş tarihinden büyük olamaz.");
    return;
  }

  const tiers = [];
  tierRowsContainer.querySelectorAll(".tier-row").forEach((row) => {
    const min = parseFloat(row.querySelector(".tier-min").value) || 0;
    const maxRaw = row.querySelector(".tier-max").value;
    const max = maxRaw === "" ? null : parseFloat(maxRaw);
    const price = parseFloat(row.querySelector(".tier-price").value);
    if (!isNaN(price)) {
      tiers.push({ min, max, price });
    }
  });

  if (tiers.length === 0) {
    alert("En az bir geçerli kademe fiyatı girmelisiniz.");
    return;
  }

  tariffs.push({
    id: Date.now(),
    type,
    startDate,
    endDate,
    prorate,
    tiers,
    extra,
    taxRate
  });

  localStorage.setItem(STORAGE_KEY_TARIFFS, JSON.stringify(tariffs));
  filterTariffType.value = type;
  renderTariffList();
  alert("Yeni tarih aralıklı tarife kaydedildi ve tüm hesaplamalar güncellendi.");
});

filterTariffType.addEventListener("change", renderTariffList);

function deleteTariff(id) {
  if (!confirm("Bu tarife dönemini silmek istediğinize emin misiniz?")) return;
  tariffs = tariffs.filter((t) => t.id !== id);
  localStorage.setItem(STORAGE_KEY_TARIFFS, JSON.stringify(tariffs));
  renderTariffList();
}

function renderTariffList() {
  const fType = filterTariffType.value;
  const container = document.getElementById("tariffListContainer");
  const filtered = tariffs
    .filter((t) => t.type === fType)
    .sort((a, b) => b.startDate.localeCompare(a.startDate));

  if (filtered.length === 0) {
    container.innerHTML = `<p class="helper-text">Bu kaynak için kayıtlı tarife dönemi yok.</p>`;
    return;
  }

  container.innerHTML = filtered
    .map((t) => {
      const unit = META[t.type].unit;
      const tierStr = t.tiers
        .map((tr) => `${tr.min}–${tr.max === null ? "∞" : tr.max} ${unit}: <strong>${tr.price} ₺</strong>`)
        .join(" | ");
      return `
        <div class="history-item">
          <div class="history-top">
            <span class="history-date">🗓️ ${t.startDate} → ${t.endDate}</span>
            <span class="badge">${t.prorate === "daily" ? "Günlük Orantılı" : "Sabit Limit"}</span>
          </div>
          <div class="tier-breakdown">${tierStr}</div>
          <div class="history-details">
            <span>${t.type === "dogalgaz" ? `Katsayı: ${t.extra}` : `Ek Bedel: ${t.extra} ₺`}</span>
            <span>Vergi/KDV: %${t.taxRate}</span>
          </div>
          <button class="btn-delete" onclick="deleteTariff(${t.id})">Tarifeyi Sil</button>
        </div>
      `;
    })
    .join("");
}

// ==========================================
// EXCEL & JSON AKTARIMLARI
// ==========================================
document.getElementById("btnExportExcel").addEventListener("click", () => {
  const wb = XLSX.utils.book_new();
  ["elektrik", "su", "dogalgaz"].forEach((type) => {
    const data = getProcessedReadings(type).map((r) => ({
      Tarih: r.date,
      Endeks: r.value,
      Birim: META[type].unit,
      Gun_Sayisi: r.days,
      Tuketim: Number(r.consumption.toFixed(3)),
      Gunluk_Ortalama: Number(r.dailyAvg.toFixed(3)),
      Degisim_Yuzde: r.dailyChangePct !== null ? Number(r.dailyChangePct.toFixed(2)) : 0,
      Tahmini_Tutar_TL: Number(r.cost.toFixed(2)),
      Hesap_Detayi: r.breakdown.join(" ; "),
      Not: r.note || ""
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    XLSX.utils.book_append_sheet(wb, ws, type.toUpperCase());
  });
  XLSX.writeFile(wb, `Sayac_Kapsamli_Rapor_${new Date().toISOString().slice(0, 10)}.xlsx`);
});

document.getElementById("btnExportJson").addEventListener("click", () => {
  const backup = { readings, tariffs, exportDate: new Date().toISOString() };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `sayac_yedek_${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
});

document.getElementById("importJsonInput").addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (event) => {
    try {
      const parsed = JSON.parse(event.target.result);
      if (parsed.readings) readings = parsed.readings;
      if (parsed.tariffs) tariffs = parsed.tariffs;
      saveReadings();
      localStorage.setItem(STORAGE_KEY_TARIFFS, JSON.stringify(tariffs));
      updateUIForTab();
      alert("Yedek başarıyla yüklendi.");
    } catch {
      alert("Geçersiz yedek dosyası.");
    }
  };
  reader.readAsText(file);
});

// İlk açılış
updateUIForTab();
